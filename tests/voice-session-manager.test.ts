import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { createExecutor } from "@/core/harness/executor";
import { InMemoryApplicationStateRepository } from "@/core/state/in-memory-repository";
import type { RealtimeCallsApi, SidebandSocket } from "@/integrations/realtime/openai-calls";
import { VoiceError, VoiceSessionManager } from "@/integrations/realtime/voice-session-manager";
import { buildRealtimeSession, type VoiceConfig } from "@/integrations/realtime/session-config";

const FAKE_KEY = "sk-test-NEVER-IN-BROWSER-0123456789";

class FakeSocket extends EventEmitter implements SidebandSocket {
  readyState = 0;
  sent: string[] = [];
  closed = false;
  open() {
    this.readyState = 1;
    this.emit("open");
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
    this.readyState = 3;
  }
}

function setup(opts: { maxActiveSessions?: number; failCreate?: boolean; config?: Partial<VoiceConfig> } = {}) {
  const repo = new InMemoryApplicationStateRepository();
  const sockets: FakeSocket[] = [];
  const calls: { sdp: string; session: unknown }[] = [];
  const hangups: string[] = [];
  const api: RealtimeCallsApi = {
    async createCall(sdp, session) {
      if (opts.failCreate) throw new Error(`upstream said: ${FAKE_KEY}`);
      calls.push({ sdp, session });
      return { answerSdp: "v=0\r\nanswer", callId: "rtc_test123" };
    },
    async hangup(callId) {
      hangups.push(callId);
    },
    openSideband() {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
  };
  let now = 1_000_000;
  const mgr = new VoiceSessionManager({
    repo,
    execute: createExecutor({ repo }),
    api,
    config: { model: "gpt-realtime-2.1", voice: "marin", transcriptionModel: "gpt-4o-mini-transcribe", turnDetection: "server_vad", ...opts.config },
    now: () => now,
    maxActiveSessions: opts.maxActiveSessions ?? 3,
    ttlMs: 60_000,
    retainEndedMs: 10_000,
  });
  return { mgr, repo, sockets, calls, hangups, advance: (ms: number) => (now += ms) };
}

describe("VoiceSessionManager", () => {
  it("issues a session token and rejects wrong or missing tokens uniformly", async () => {
    const { mgr } = setup();
    const created = await mgr.create();
    expect(created.sessionToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(() => mgr.authorize(created.sessionId, "nope")).toThrow(VoiceError);
    expect(() => mgr.authorize(created.sessionId, undefined)).toThrow(VoiceError);
    expect(() => mgr.authorize("vs_other", created.sessionToken)).toThrow(VoiceError);
    expect(mgr.authorize(created.sessionId, created.sessionToken)).toBeTruthy();
  });

  it("limits concurrent active sessions", async () => {
    const { mgr } = setup({ maxActiveSessions: 1 });
    await mgr.create();
    await expect(mgr.create()).rejects.toMatchObject({ code: "TOO_MANY_SESSIONS" });
  });

  it("starts the call once with tools + instructions, opens the sideband, and routes events", async () => {
    const { mgr, sockets, calls } = setup();
    const created = await mgr.create();
    const s = mgr.authorize(created.sessionId, created.sessionToken);
    const answer = await mgr.startCall(s, "v=0\r\noffer");
    expect(answer).toBe("v=0\r\nanswer");
    const session = calls[0]!.session as { type: string; model: string; tools: { name: string }[]; audio: { output: { voice: string } } };
    expect(session).toMatchObject({ type: "realtime", model: "gpt-realtime-2.1", audio: { output: { voice: "marin" } } });
    expect(session.tools.map((t) => t.name)).toEqual(["propose_answers", "confirm_answers"]);
    await expect(mgr.startCall(s, "v=0\r\noffer")).rejects.toMatchObject({ code: "CALL_ALREADY_STARTED" });

    sockets[0]!.open();
    expect(sockets[0]!.sent.map((m) => JSON.parse(m).type)).toEqual(["response.create"]); // opening greeting
    sockets[0]!.emit("message", Buffer.from(JSON.stringify({ type: "input_audio_buffer.committed", item_id: "u1" })));
    sockets[0]!.emit("message", Buffer.from("not json"));
    await new Promise((r) => setTimeout(r, 0));
    const snap = await mgr.snapshot(s);
    expect(snap.session.sidebandStatus).toBe("open");
    expect(snap.timeline.map((e) => e.kind)).toEqual(expect.arrayContaining(["call_created", "sideband_open", "user_turn_committed"]));
  });

  it("rejects non-SDP bodies", async () => {
    const { mgr } = setup();
    const c = await mgr.create();
    await expect(mgr.startCall(mgr.authorize(c.sessionId, c.sessionToken), "hello")).rejects.toMatchObject({ code: "INVALID_SDP" });
  });

  it("maps upstream failures to a stable code without leaking upstream text", async () => {
    const { mgr } = setup({ failCreate: true });
    const c = await mgr.create();
    const s = mgr.authorize(c.sessionId, c.sessionToken);
    const err = await mgr.startCall(s, "v=0\r\noffer").catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "UPSTREAM_CALL_FAILED", httpStatus: 502 });
    expect(JSON.stringify(await mgr.snapshot(s))).not.toContain(FAKE_KEY);
  });

  it("end hangs up the call, closes the sideband and is idempotent", async () => {
    const { mgr, sockets, hangups } = setup();
    const c = await mgr.create();
    const s = mgr.authorize(c.sessionId, c.sessionToken);
    await mgr.startCall(s, "v=0\r\noffer");
    sockets[0]!.open();
    await mgr.end(s, "client_end");
    await mgr.end(s, "client_end");
    expect(hangups).toEqual(["rtc_test123"]);
    expect(sockets[0]!.closed).toBe(true);
    expect((await mgr.snapshot(s)).session).toMatchObject({ status: "ended", endReason: "client_end" });
  });

  it("reconnects the sideband after an unexpected close, up to the limit", async () => {
    const { mgr, sockets } = setup();
    const c = await mgr.create();
    const s = mgr.authorize(c.sessionId, c.sessionToken);
    await mgr.startCall(s, "v=0\r\noffer");
    sockets[0]!.open();
    sockets[0]!.emit("close", 1006);
    expect((await mgr.snapshot(s)).session.sidebandStatus).toBe("reconnecting");
    await new Promise((r) => setTimeout(r, 600));
    expect(sockets).toHaveLength(2);
    sockets[1]!.open();
    expect(sockets[1]!.sent).toEqual([]); // no second greeting on reconnect
  });

  it("expires idle sessions and later deletes their state", async () => {
    const { mgr, repo, advance } = setup();
    const c = await mgr.create();
    advance(61_000);
    await mgr.sweep();
    expect((await mgr.snapshot(mgr.authorize(c.sessionId, c.sessionToken))).session.endReason).toBe("expired");
    advance(11_000);
    await mgr.sweep();
    expect(await repo.getState(c.sessionId)).toBeUndefined();
    expect(() => mgr.authorize(c.sessionId, c.sessionToken)).toThrow(VoiceError);
  });

  it("the browser snapshot never contains the token or the API key", async () => {
    const { mgr } = setup();
    const c = await mgr.create();
    const json = JSON.stringify(await mgr.snapshot(mgr.authorize(c.sessionId, c.sessionToken)));
    expect(json).not.toContain(c.sessionToken);
    expect(json).not.toContain("sk-");
  });

  it("validates client metrics", async () => {
    const { mgr } = setup();
    const c = await mgr.create();
    const s = mgr.authorize(c.sessionId, c.sessionToken);
    expect(() => mgr.recordClientMetric(s, { kind: "first_audible_after_speech_stopped", valueMs: 640 })).not.toThrow();
    expect(() => mgr.recordClientMetric(s, { kind: "made_up", valueMs: 1 })).toThrow(VoiceError);
    expect(() => mgr.recordClientMetric(s, { kind: "interruption_to_silence", valueMs: -5 })).toThrow(VoiceError);
  });

  describe("on-screen confirmation", () => {
    async function withProposal() {
      const ctx = setup({ config: { levelGateDb: 0 } }); // no browser level reports in this test
      const c = await ctx.mgr.create();
      const s = ctx.mgr.authorize(c.sessionId, c.sessionToken);
      await ctx.mgr.startCall(s, "v=0\r\noffer");
      ctx.sockets[0]!.open();
      // The model proposes through the sideband, as in a live call.
      const msg = (e: object) => ctx.sockets[0]!.emit("message", Buffer.from(JSON.stringify(e)));
      msg({ type: "input_audio_buffer.speech_started", item_id: "u1" });
      msg({ type: "input_audio_buffer.committed", item_id: "u1" });
      msg({ type: "conversation.item.input_audio_transcription.completed", item_id: "u1", transcript: "My first name is Maria." });
      await new Promise((r) => setTimeout(r, 20)); // gate accepts the turn
      msg({ type: "response.created", response: { id: "r1" } });
      msg({
        type: "response.done",
        response: { id: "r1", status: "completed", output: [{ type: "function_call", name: "propose_answers", call_id: "cp", arguments: JSON.stringify({ expectedVersion: 0, answers: [{ fieldId: "applicant.first_name", value: "Maria" }] }) }] },
      });
      await new Promise((r) => setTimeout(r, 20));
      const snap = await ctx.mgr.snapshot(s);
      return { ...ctx, s, proposalId: snap.application!.fields[0]!.proposed!.proposalId };
    }

    it("confirms the displayed proposal and tells the model", async () => {
      const { mgr, s, sockets, proposalId } = await withProposal();
      const result = await mgr.confirmOnScreen(s, { proposalId, expectedVersion: 1 });
      expect(result).toMatchObject({ ok: true, version: 2 });
      const snap = await mgr.snapshot(s);
      expect(snap.application!.fields[0]).toMatchObject({ status: "confirmed", confirmed: { value: "Maria" } });
      expect(snap.executionEvents.at(-1)).toMatchObject({ evidence: "ui_click:affirmative:ui_click" });
      const last = JSON.parse(sockets[0]!.sent.at(-1)!);
      expect(last).toMatchObject({ type: "conversation.item.create", item: { type: "message", role: "system" } });
      expect(snap.timeline.some((e) => e.kind === "screen_confirmation")).toBe(true);
    });

    it("rejects malformed bodies and stale versions", async () => {
      const { mgr, s, proposalId } = await withProposal();
      await expect(mgr.confirmOnScreen(s, { proposalId })).rejects.toMatchObject({ code: "INVALID_CONFIRMATION" });
      expect(await mgr.confirmOnScreen(s, { proposalId, expectedVersion: 0 })).toMatchObject({ ok: false, code: "STALE_VERSION" });
    });

    it("refuses after the session ended", async () => {
      const { mgr, s, proposalId } = await withProposal();
      await mgr.end(s, "client_end");
      await expect(mgr.confirmOnScreen(s, { proposalId, expectedVersion: 1 })).rejects.toMatchObject({ code: "SESSION_ENDED" });
    });
  });

  describe("voice modes and input configuration (TASK-002.2)", () => {
    const state = { sessionId: "s", applicationId: "a", actorId: "x", version: 0, answers: {}, proposalHistory: [], updatedAt: "" } as never;
    const base: VoiceConfig = { model: "gpt-realtime-2.1", voice: "marin", transcriptionModel: "gpt-4o-transcribe", turnDetection: "server_vad" };
    type Input = { audio: { input: { turn_detection: unknown; noise_reduction: unknown; transcription: { prompt?: string } } } };

    it("gate on: VAD detects and commits but never creates or interrupts responses itself", () => {
      const s = buildRealtimeSession({ ...base, vadThreshold: 0.75, vadSilenceMs: 700, vadPrefixMs: 300, noiseReduction: "far_field" }, state) as unknown as Input;
      expect(s.audio.input.turn_detection).toEqual({ type: "server_vad", create_response: false, interrupt_response: false, threshold: 0.75, silence_duration_ms: 700, prefix_padding_ms: 300 });
      expect(s.audio.input.noise_reduction).toEqual({ type: "far_field" });
    });

    it("gate off restores TASK-002.1 behaviour; noise reduction off is null", () => {
      const s = buildRealtimeSession({ ...base, inputGate: false, noiseReduction: "off" }, state) as unknown as Input;
      expect(s.audio.input.turn_detection).toMatchObject({ type: "server_vad", create_response: true, interrupt_response: true });
      expect(s.audio.input.noise_reduction).toBeNull();
    });

    it("push-to-talk disables turn detection (the server commits on release)", () => {
      const s = buildRealtimeSession({ ...base, noiseReduction: "near_field" }, state, "push_to_talk") as unknown as Input;
      expect(s.audio.input.turn_detection).toBeNull();
      expect(s.audio.input.noise_reduction).toEqual({ type: "near_field" });
    });

    it("the transcription prompt can be disabled for baseline comparison only", () => {
      expect((buildRealtimeSession(base, state) as unknown as Input).audio.input.transcription.prompt).toBeTruthy();
      expect((buildRealtimeSession({ ...base, transcriptionPrompt: false }, state) as unknown as Input).audio.input.transcription.prompt).toBeUndefined();
    });

    it("creates a push-to-talk session, sends turn_detection null, and drives the input buffer from press/release", async () => {
      const { mgr, sockets, calls, advance } = setup();
      const c = await mgr.create({ mode: "push_to_talk" });
      expect(c.mode).toBe("push_to_talk");
      const s = mgr.authorize(c.sessionId, c.sessionToken);
      await mgr.startCall(s, "v=0\r\noffer");
      expect((calls[0]!.session as Input).audio.input.turn_detection).toBeNull();
      sockets[0]!.open();
      await mgr.pushToTalk(s, { action: "start" });
      advance(800);
      await mgr.pushToTalk(s, { action: "stop" });
      const types = sockets[0]!.sent.map((m) => JSON.parse(m).type);
      expect(types).toEqual(["response.create", "input_audio_buffer.clear", "input_audio_buffer.commit"]);
      const snap = await mgr.snapshot(s);
      expect(snap.session).toMatchObject({ mode: "push_to_talk", input: { gate: true } });
      await expect(mgr.pushToTalk(s, { action: "hold" })).rejects.toMatchObject({ code: "INVALID_MODE" });
    });

    it("rejects unknown modes and push-to-talk on a hands-free session", async () => {
      const { mgr } = setup();
      await expect(mgr.create({ mode: "always_on" })).rejects.toMatchObject({ code: "INVALID_MODE" });
      await expect(mgr.create({ mode: "hands_free", extra: 1 })).rejects.toMatchObject({ code: "INVALID_MODE" });
      const c = await mgr.create();
      const s = mgr.authorize(c.sessionId, c.sessionToken);
      await mgr.startCall(s, "v=0\r\noffer");
      await expect(mgr.pushToTalk(s, { action: "start" })).rejects.toMatchObject({ code: "WRONG_MODE" });
    });

    it("the browser snapshot lists gate decisions without transcript text", async () => {
      const { mgr, sockets } = setup({ config: { levelGateDb: 0 } });
      const c = await mgr.create();
      const s = mgr.authorize(c.sessionId, c.sessionToken);
      await mgr.startCall(s, "v=0\r\noffer");
      sockets[0]!.open();
      const msg = (e: object) => sockets[0]!.emit("message", Buffer.from(JSON.stringify(e)));
      msg({ type: "input_audio_buffer.speech_started", item_id: "n1" });
      msg({ type: "input_audio_buffer.committed", item_id: "n1" });
      msg({ type: "conversation.item.input_audio_transcription.completed", item_id: "n1", transcript: "Mumma mumma" , logprobs: [{ logprob: -2 }, { logprob: -2 }] });
      await new Promise((r) => setTimeout(r, 20));
      const snap = await mgr.snapshot(s);
      expect(snap.inputTurns).toEqual([{ turnId: "turn_1", itemId: "n1", speechIndex: 1, state: "rejected", reason: "babble", bargedIn: false, levelDb: null }]);
      expect(snap.session.input.rejectedInARow).toBe(1);
      expect(JSON.stringify(snap)).not.toContain("umma");
      expect(sockets[0]!.sent.map((m) => JSON.parse(m))).toContainEqual({ type: "conversation.item.delete", item_id: "n1" });
    });
  });
});

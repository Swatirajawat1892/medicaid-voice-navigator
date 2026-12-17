import { callEnded } from "../scripts/testing/live-call.mjs";
import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { createExecutor } from "@/core/harness/executor";
import { InMemoryApplicationStateRepository } from "@/core/state/in-memory-repository";
import type { RealtimeCallsApi, SidebandSocket } from "@/integrations/realtime/openai-calls";
import { VoiceError, VoiceSessionManager } from "@/integrations/realtime/voice-session-manager";
import { buildRealtimeSession, DOMAIN_TRANSCRIPTION_PROMPT, micConstraints, NEUTRAL_TRANSCRIPTION_PROMPT } from "@/integrations/realtime/session-config";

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

function setup(opts: { maxActiveSessions?: number; failCreate?: boolean; hangupError?: Error } = {}) {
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
      if (opts.hangupError) throw opts.hangupError;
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
    config: { model: "gpt-realtime-2.1", voice: "marin", transcriptionModel: "gpt-4o-mini-transcribe", turnDetection: "server_vad" },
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

  it.each([["accepted", undefined, true], ["already over", Object.assign(new Error("x"), { status: 404 }), true], ["server error", Object.assign(new Error("x"), { status: 500 }), false], ["no network", new Error("x"), false]])("says whether the provider confirmed the end: %s (paid scripts depend on it)", async (_, hangupError, confirmed) => {
    const { mgr } = setup({ hangupError });
    const c = await mgr.create(), s = mgr.authorize(c.sessionId, c.sessionToken);
    await mgr.startCall(s, "v=0\r\noffer");
    expect(callEnded(await mgr.snapshot(s))).toBe(false);
    await mgr.end(s, "client_end");
    expect((await mgr.snapshot(s)).session.status).toBe("ended"); // in every case, so this is no proof
    expect(callEnded(await mgr.snapshot(s))).toBe(confirmed);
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

  describe("effective Realtime session config (TASK-002.2)", () => {
    const state = { sessionId: "s", applicationId: "a", actorId: "x", version: 0, answers: {}, proposalHistory: [], updatedAt: "" };
    const base = { model: "gpt-realtime-2.1", voice: "marin", transcriptionModel: "gpt-4o-transcribe", turnDetection: "server_vad" as const };

    it("guarded default: no automatic responses, interruption kept, far-field NR, neutral prompt, explicit VAD", () => {
      const session = buildRealtimeSession(base, state) as unknown as { audio: { input: Record<string, unknown> } };
      expect(session.audio.input.turn_detection).toEqual({
        type: "server_vad", create_response: false, interrupt_response: true, threshold: 0.5, prefix_padding_ms: 300, silence_duration_ms: 500,
      });
      expect(session.audio.input.noise_reduction).toEqual({ type: "far_field" });
      expect(session.audio.input.transcription).toEqual({ model: "gpt-4o-transcribe", language: "en", prompt: NEUTRAL_TRANSCRIPTION_PROMPT });
    });

    it("every knob is applied: prompt modes, NR off/near, VAD values, gate off", () => {
      const cfg = { ...base, transcriptionPrompt: "none" as const, noiseReduction: "off" as const, vadThreshold: 0.65, vadSilenceMs: 700, vadPrefixPaddingMs: 300, inputGate: "off" as const };
      const a = buildRealtimeSession(cfg, state) as unknown as { audio: { input: Record<string, Record<string, unknown> | null> } };
      expect(a.audio.input.transcription).toEqual({ model: "gpt-4o-transcribe", language: "en" });
      expect(a.audio.input.noise_reduction).toBeNull();
      expect(a.audio.input.turn_detection).toMatchObject({ create_response: true, threshold: 0.65, silence_duration_ms: 700 });
      const d = buildRealtimeSession({ ...base, transcriptionPrompt: "domain", noiseReduction: "near_field" }, state) as unknown as { audio: { input: Record<string, Record<string, unknown>> } };
      expect(d.audio.input.transcription!.prompt).toBe(DOMAIN_TRANSCRIPTION_PROMPT);
      expect(d.audio.input.noise_reduction).toEqual({ type: "near_field" });
    });

    it("the browser receives mic constraints that always keep echo cancellation and noise suppression", async () => {
      const { mgr } = setup();
      const c = await mgr.create();
      expect(c.mic).toEqual({ echoCancellation: true, noiseSuppression: true, autoGainControl: true });
      const off = micConstraints({ ...base, micAutoGainControl: false });
      expect(off).toEqual({ echoCancellation: true, noiseSuppression: true, autoGainControl: false });
    });
  });

  describe("typed input and client audio report", () => {
    async function live() {
      const ctx = setup();
      const c = await ctx.mgr.create();
      const s = ctx.mgr.authorize(c.sessionId, c.sessionToken);
      await ctx.mgr.startCall(s, "v=0\r\noffer");
      ctx.sockets[0]!.open();
      return { ...ctx, s };
    }

    it("a typed name becomes a proposal (typed evidence) and the model is asked to read it back", async () => {
      const { mgr, s, sockets } = await live();
      // The greeting must finish first: one response at a time.
      const msg = (e: object) => sockets[0]!.emit("message", Buffer.from(JSON.stringify(e)));
      msg({ type: "response.created", response: { id: "r0" } });
      msg({ type: "response.done", response: { id: "r0", status: "completed", output: [] } });
      await new Promise((r) => setTimeout(r, 0));
      const result = await mgr.proposeTyped(s, { value: "Siobhan", expectedVersion: 0 });
      expect(result).toMatchObject({ ok: true, version: 1 });
      const snap = await mgr.snapshot(s);
      expect(snap.application!.fields[0]).toMatchObject({ status: "proposed", proposed: { value: "Siobhan" }, confirmed: null });
      expect(snap.executionEvents.at(-1)).toMatchObject({ evidence: "typed:affirmative:typed" });
      await new Promise((r) => setTimeout(r, 0));
      const types = sockets[0]!.sent.map((m) => JSON.parse(m).type);
      expect(types.slice(-2)).toEqual(["conversation.item.create", "response.create"]);
    });

    it("typed input is validated", async () => {
      const { mgr, s } = await live();
      await expect(mgr.proposeTyped(s, { value: "", expectedVersion: 0 })).rejects.toMatchObject({ code: "INVALID_TYPED_VALUE" });
      expect(await mgr.proposeTyped(s, { value: "R2-D2", expectedVersion: 0 })).toMatchObject({ ok: false, code: "INVALID_VALUE" });
    });

    it("records the browser's actual mic settings and rejects unknown fields", async () => {
      const { mgr, s } = await live();
      const report = {
        audioTracks: 1, liveAudioTracks: 1, peerConnections: 1,
        settings: { echoCancellation: true, noiseSuppression: true, autoGainControl: false, sampleRate: 48000, channelCount: 1 },
        requested: { echoCancellation: true, noiseSuppression: true, autoGainControl: false },
      };
      mgr.recordClientAudio(s, report);
      expect((await mgr.snapshot(s)).session.clientAudio).toMatchObject(report);
      expect(() => mgr.recordClientAudio(s, { ...report, deviceLabel: "Mic" })).toThrow(VoiceError);
    });

    it("the greeting is requested once even across sideband reconnects", async () => {
      const { mgr, s, sockets } = await live();
      sockets[0]!.emit("close", 1006);
      await new Promise((r) => setTimeout(r, 600));
      sockets[1]!.open();
      const greetings = (await mgr.snapshot(s)).timeline.filter((e) => e.kind === "greeting_requested");
      expect(greetings).toHaveLength(1);
    });
  });

  describe("on-screen confirmation", () => {
    async function withProposal() {
      const ctx = setup();
      const c = await ctx.mgr.create();
      const s = ctx.mgr.authorize(c.sessionId, c.sessionToken);
      await ctx.mgr.startCall(s, "v=0\r\noffer");
      ctx.sockets[0]!.open();
      // The model proposes through the sideband, as in a live call.
      const msg = (e: object) => ctx.sockets[0]!.emit("message", Buffer.from(JSON.stringify(e)));
      msg({ type: "input_audio_buffer.committed", item_id: "u1" });
      msg({ type: "conversation.item.input_audio_transcription.completed", item_id: "u1", transcript: "My first name is Maria." });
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
});

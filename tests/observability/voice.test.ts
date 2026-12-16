import { afterEach, describe, expect, it, vi } from "vitest";
import { registerEvent } from "@/observability/harness-instrumentation";
import { registerVocabulary } from "@/observability/vocabulary";
import { Collector, observe, SESSION, settle, voiceCall } from "./helpers";

/** TASK-OBS-001. Traces, metrics and logs of the real voice runtime; only the provider is simulated. SYNTHETIC data. */
let o: ReturnType<typeof observe>;
afterEach(() => { o?.stop(); vi.useRealTimers(); });
const USAGE = { input_tokens: 100, output_tokens: 40, input_token_details: { text_tokens: 70, audio_tokens: 30, cached_tokens: 50, cached_tokens_details: { text_tokens: 40, audio_tokens: 10 } }, output_token_details: { text_tokens: 10, audio_tokens: 30 } };

async function answered() {
  o = observe();
  const t = await voiceCall(o.signals);
  await t.replies(`Welcome. ${/exactly: "([^"]+)"/.exec(JSON.parse(JSON.stringify((t.sent.find((e) => e.type === "response.create")!.response as { instructions: string }).instructions)))![1]!}`);
  await t.says("I'm helping someone.");
  await t.replies(null, { tool: ["propose_answer", { value: "helper" }], usage: USAGE });
  await t.replies(t.line());
  return t;
}
const end = async (t: Awaited<ReturnType<typeof answered>>, reason = "client_end") => { t.c.record({ kind: "session_ended", reason }); await settle(); return o.collector; };

describe("voice traces", () => {
  it("has one trace per turn, linked to the session, with the operations that really ran", async () => {
    const t = await answered();
    await t.says("Yes, that's correct.");
    await t.replies(t.line());
    const c = await end(t);

    const [session] = c.named("voice.session");
    const turns = c.named("voice.turn");
    expect(turns.map((s) => [s.metadata.trigger, s.metadata.turnId, s.metadata.decision])).toEqual([["greeting", undefined, undefined], ["speech", "turn_1", "accepted"], ["speech", "turn_2", "accepted"]]);
    expect(new Set(turns.map((s) => s.traceId)).size).toBe(3);
    for (const s of turns) {
      expect(s.parentSpanId).toBeUndefined();
      expect(s.links).toEqual([{ traceId: session!.traceId, spanId: session!.id }]);
      expect(s.metadata.sessionId).toBe(SESSION);
      expect(s.tags).toEqual(["synthetic", "voice"]);
    }
    expect(c.below(c.turn("turn_1"))).toEqual(expect.arrayContaining(["audio.speech_detection", "speech.transcription", "harness.input_gate", "harness.plan_reply", "harness.plan_reply > context.build", "realtime.response", "tool.execute", "tool.execute > harness.grounding", "audio.playback", "audio.readback"]));
    expect(c.below(c.turn("turn_2"))).toContain("harness.plan_reply > harness.confirmation");
    // The whole tool call, and the reply that asked for it, carry the same response ID.
    const tool = c.named("tool.execute")[0]!;
    expect(tool.metadata).toMatchObject({ tool: "propose_answer", toolCallId: "call_4", responseId: "resp_4", status: "executed", sessionId: SESSION, turnId: "turn_1" });
    expect(c.named("realtime.response").some((s) => s.metadata.responseId === "resp_4" && s.traceId === tool.traceId)).toBe(true);
  });

  it("every span that was started is ended, and nothing is kept after the session", async () => {
    const t = await answered();
    await t.starts(); // still talking when the call ends
    const c = await end(t, "replaced");
    expect(c.started.map((s) => s.id).filter((id) => !c.ended.some((s) => s.id === id))).toEqual([]);
    expect(t.recorder!.openTurns).toBe(0);
    expect(c.named("voice.turn").at(-1)).toMatchObject({ outcome: "aborted", stopReason: "replaced" });
    expect(c.named("voice.session")[0]!.metadata).toMatchObject({ reason: "replaced", status: "completed" });
    // Late events of the provider change nothing.
    const before = c.events.length;
    await t.replies("Too late.");
    await settle();
    expect(c.events.length).toBe(before);
  });

  it("records a cancelled reply, an interrupted read-back and what cut it off", async () => {
    const t = await answered();
    await t.says("Yes, that's correct.");
    await t.replies(t.line());
    await t.says("No.");
    await t.replies(t.line(), { heard: "playing" });
    await t.starts();
    await t.ev({ type: "output_audio_buffer.cleared", response_id: "resp_0" });
    await t.ends("um", 0.5);
    await t.replies(null, { status: "cancelled", reason: "turn_detected" });
    const c = await end(t);
    expect(c.named("audio.playback").some((s) => s.metadata.status === "interrupted")).toBe(true);
    expect(c.named("audio.interruption")[0]!.metadata).toMatchObject({ cause: "speech_detected" });
    expect(c.named("audio.readback").at(-1)!.metadata.status).toBe("interrupted");
    expect(c.values("voice_interruption", { cause: "speech_detected" })).toEqual([1]);
    // It belongs to the turn whose reply was cut off, not to the one that cut it off.
    expect(c.logs.find((l) => l.message === "readback.interrupted")!.traceId).toBe(c.turn("turn_3").traceId);
    // Only suspected: the gate rejected the sound, nobody listened to it.
    expect(c.values("voice_suspected_false_interruption", { reason: "noise_only" })).toEqual([1]);
    expect(c.named("realtime.response").at(-1)).toMatchObject({ outcome: "aborted", stopReason: "turn_detected", metadata: { status: "cancelled" } });
  });

  it("a reply belongs to the turn it answers, also when noise was heard in between", async () => {
    const t = await answered();
    // "Yes." is complete, but before it is transcribed another sound starts and turns out to be noise.
    await t.starts();
    await t.ev({ type: "input_audio_buffer.speech_stopped", audio_end_ms: 1 });
    await t.ev({ type: "input_audio_buffer.committed", item_id: "item_yes" });
    await t.starts();
    await t.ev({ type: "conversation.item.input_audio_transcription.completed", item_id: "item_yes", transcript: "Yes, that's correct.", logprobs: [{ token: "Yes, that's correct.", logprob: -0.01 }] });
    // Longer than a turn without events is kept open.
    await new Promise((r) => setTimeout(r, 1700));
    await t.ends("um");
    await t.replies(t.line());
    const c = await end(t);
    expect(c.below(c.turn("turn_2"))).toEqual(expect.arrayContaining(["harness.plan_reply > harness.confirmation", "realtime.response", "audio.playback"]));
    expect(c.below(c.turn("turn_3"))).toEqual(["audio.speech_detection", "speech.transcription", "harness.input_gate"]);
  });

  it("ends a quiet turn at its last event, not at the end of the wait", async () => {
    o = observe();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const t = o;
    const { VoiceRecorder } = await import("@/observability/voice-instrumentation");
    const r = new VoiceRecorder(t.signals, { sessionId: SESSION, savedApplication: true, model: "gpt-realtime-2.1", transcriptionModel: "gpt-4o-transcribe" });
    r.event({ kind: "user_speech_started" });
    vi.advanceTimersByTime(800);
    r.event({ kind: "user_speech_stopped" });
    r.event({ kind: "user_turn_committed", turnId: "turn_1", itemId: "item_1" });
    vi.advanceTimersByTime(300);
    r.event({ kind: "user_transcript", turnId: "turn_1" });
    r.event({ kind: "turn_decided", turnId: "turn_1", status: "rejected", reason: "empty" });
    vi.advanceTimersByTime(10_000);
    const [turn] = t.collector.named("voice.turn");
    expect(turn!.endTime!.getTime() - turn!.startTime.getTime()).toBe(1100);
    expect(t.collector.values("voice_transcription_ms")).toEqual([300]);
  });

  it("limits how many turns can be open", async () => {
    o = observe();
    const { VoiceRecorder } = await import("@/observability/voice-instrumentation");
    const r = new VoiceRecorder(o.signals, { sessionId: SESSION, savedApplication: true, model: "gpt-realtime-2.1", transcriptionModel: "gpt-4o-transcribe" });
    for (let i = 1; i <= 50; i++) { r.event({ kind: "user_speech_started" }); r.event({ kind: "user_turn_committed", turnId: `turn_${i}`, itemId: `item_${i}` }); }
    expect(r.openTurns).toBeLessThanOrEqual(8);
    expect(o.signals.problems.errors).toBe(0);
  });

  it("keeps token counts exactly as reported, with cached ones apart, and says when they are incomplete", async () => {
    const t = await answered();
    await t.says("Yes, that's correct.");
    await t.replies(t.line(), { usage: { input_tokens: 0, output_tokens: 9, output_token_details: { text_tokens: 9 } } });
    const c = await end(t);
    const used = c.named("realtime.response").filter((s) => s.attributes.usage);
    expect(used[0]!.attributes).toMatchObject({ model: "gpt-realtime-2.1", provider: "openai", usage: { inputTokens: 100, outputTokens: 40, inputDetails: { text: 30, audio: 20, cacheRead: 50 }, outputDetails: { text: 10, audio: 30 } } });
    expect(used[1]!.attributes.usageIncomplete).toBe(true);
    expect(c.values("mastra_model_total_input_tokens")).toContain(100);
    // Mastra has no price for this model, so nothing may look like a cost. If this fails after an update, look at the new estimate first.
    expect(c.metrics.filter((m) => m.costContext?.estimatedCost !== undefined || m.costContext?.costMetadata)).toEqual([]);
  });
});

describe("metrics and logs", () => {
  it("records decisions, questions and tools with fixed labels and no IDs", async () => {
    const t = await answered();
    await t.says("Maybe, I think so.");
    await t.replies(t.line());
    await t.says("Hm.", 0.05);
    t.recorder!.clientMetric({ kind: "first_audible_after_speech_stopped", valueMs: 900 });
    const c = await end(t);
    expect(c.values("voice_input", { decision: "accepted" })).toHaveLength(2);
    expect(c.values("voice_input", { decision: "rejected", reason: "noise_only" })).toHaveLength(1);
    expect(c.values("confirmation", { code: "UNCERTAIN", reason: "hedge" })).toEqual([1]);
    expect(c.values("grounding", { status: "accepted" })).toEqual([1]);
    expect(c.values("tool_call", { tool: "propose_answer", status: "executed" })).toEqual([1]);
    expect(c.values("form_question", { status: "asked" })).toEqual([1]);
    expect(c.values("context_characters").every((v) => v > 500)).toBe(true);
    expect(c.values("voice_first_audible_ms")).toEqual([900]);
    expect(c.values("mastra_agent_duration_ms").length).toBeGreaterThan(0);
    for (const m of c.metrics) for (const v of Object.values(m.labels)) expect(v).not.toMatch(/vs_|resp_|call_|turn_|cand_|item_|[0-9a-f]{8}-/);
  });

  it("writes structured logs that lead to their trace", async () => {
    const t = await answered();
    await t.says("Maybe, I think so.");
    const c = await end(t);
    const rejected = c.logs.find((l) => l.message === "confirmation.rejected")!;
    expect(rejected).toMatchObject({ level: "warn", traceId: c.turn("turn_2").traceId, data: { event: "confirmation.rejected", code: "UNCERTAIN", reason: "hedge", fieldId: "parties.respondent_role", attempt: 1, retry: 0, candidates: "cand_0001", grouping: "single", userTurns: "2-2", readBackState: "delivered", channel: "voice" }, correlationContext: { sessionId: SESSION } });
    expect(c.logs.map((l) => l.message)).toEqual(expect.arrayContaining(["session.started", "input.accepted", "grounding.accepted", "tool.executed", "readback.delivered", "session.ended"]));
  });

  it("does not write the same entry endlessly", async () => {
    o = observe();
    const t = await voiceCall(o.signals);
    for (let i = 0; i < 100; i++) t.c.record({ kind: "provider_error", code: "server_error" });
    await settle();
    expect(o.collector.logs.filter((l) => l.message === "provider.error")).toHaveLength(20);
  });

  it("takes events of a later version once they are registered, still through the allowlist", async () => {
    o = observe();
    const t = await voiceCall(o.signals);
    const later = () => t.c.record({ kind: "test_progress", status: "collecting", code: "Robert", fieldId: "applicant.first_name" });
    later();
    await settle();
    expect(o.collector.logs.some((l) => l.message === "test.progress")).toBe(false);
    registerVocabulary({ events: ["test.progress"] });
    registerEvent("test_progress", (e) => ({ event: "test.progress", data: { status: String(e.status) } }));
    later();
    await settle();
    expect(o.collector.logs.find((l) => l.message === "test.progress")!.data).toMatchObject({ status: "collecting", code: "unlisted", fieldId: "applicant.first_name" });
    expect(o.collector.everything).not.toContain("Robert");
  });

  it("has every code of the real conversation in its vocabulary", async () => {
    const t = await answered();
    await t.says("Maybe, I think so.");
    await t.replies(null, { tool: ["confirm_answer", { candidate_id: "cand_0001" }] });
    await t.replies(t.line());
    const c = await end(t);
    expect(c.everything).not.toContain("unlisted");
    expect(o.signals.problems).toEqual({ metadata: 0, errors: 0 });
  });
});

describe("the conversation itself", () => {
  /** The same call with and without observability: what is sent to the provider must be identical. */
  const script = async (signals: Parameters<typeof voiceCall>[0]) => {
    const t = await voiceCall(signals);
    await t.replies("Welcome. Are you the contact person for this application, an authorized representative, or someone helping to fill it out?");
    await t.says("I'm helping someone.");
    await t.replies(null, { tool: ["propose_answer", { value: "helper" }] });
    await t.replies(t.line());
    await t.says("Maybe.");
    await t.replies(t.line());
    await t.says("um");
    await t.says("Yes, that's correct.");
    await t.replies(t.line());
    return { sent: t.sent, state: t.app.s.state, timeline: t.c.timeline.map((e) => ({ ...e, atMs: 0, durationMs: 0, sinceSpeechStoppedMs: 0 })) };
  };
  it("is the same with observability, without it, and with an exporter that always fails", async () => {
    const plain = await script(null);
    o = observe();
    expect(await script(o.signals)).toEqual(plain);
    o.stop();
    const broken = new Collector();
    const fail = () => { throw new Error("storage is gone"); };
    Object.assign(broken, { exportTracingEvent: fail, onLogEvent: async () => fail(), onMetricEvent: fail });
    o = observe(broken);
    expect(await script(o.signals)).toEqual(plain);
    await settle();
    expect(o.safe.stats.failed).toBeGreaterThan(10);
  });
  it("survives an instrumentation that is broken inside", async () => {
    const plain = await script(null);
    o = observe();
    vi.spyOn(o.signals, "root").mockImplementation(() => { throw new Error("bug"); });
    const { telemetry } = await import("@/observability");
    expect(() => telemetry.voiceSession({ sessionId: SESSION, savedApplication: true, model: "gpt-realtime-2.1", transcriptionModel: "gpt-4o-transcribe" }).event({ kind: "session_created" })).not.toThrow();
    vi.restoreAllMocks();
    vi.spyOn(o.signals, "metric").mockImplementation(() => { throw new Error("bug"); });
    expect(await script(o.signals)).toEqual(plain);
    expect(o.signals.problems.errors).toBeGreaterThan(5);
  });
});

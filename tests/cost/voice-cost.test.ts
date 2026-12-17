import { afterEach, describe, expect, it } from "vitest";
import { sessionFrom } from "@/cost/report";
import { NO_PRICES } from "@/cost/pricing";
import { applicationRef } from "@/integrations/realtime/voice-session-manager";
import { VoiceRecorder } from "@/observability/voice-instrumentation";
import { observe, SESSION, settle, voiceCall } from "../observability/helpers";

/** TASK-COST-001. The real voice runtime with mocked provider events. Not a live test. */
let o: ReturnType<typeof observe>;
afterEach(() => o?.stop());
const USAGE = { input_tokens: 1000, output_tokens: 40, input_token_details: { text_tokens: 700, audio_tokens: 300, cached_tokens: 500, cached_tokens_details: { text_tokens: 400, audio_tokens: 100 } }, output_token_details: { text_tokens: 10, audio_tokens: 30 } };
const COST = (300 * 4 + 400 * 0.4 + 200 * 32 + 100 * 0.4 + 10 * 24 + 30 * 64) / 1e6;

async function call() {
  o = observe();
  const t = await voiceCall(o.signals);
  t.c.record({ kind: "caller", status: "synthetic" });
  await t.replies("Welcome. Are you the contact person for this application, an authorized representative, or someone helping to fill it out?", { usage: USAGE });
  await t.says("I'm helping someone.");
  await t.replies(null, { tool: ["propose_answer", { value: "helper" }], usage: USAGE });
  await t.replies(t.line(), { usage: USAGE });
  await t.says("Yes, that's correct.");
  return t;
}
const end = async (t: Awaited<ReturnType<typeof call>>) => { t.c.record({ kind: "session_ended", reason: "client_end" }); await settle(); return o.collector; };

describe("cost of a voice call", () => {
  it("is on every reply, with its tokens, cache, purpose and price list", async () => {
    const c = await end(await call());
    const [greeting, tool, readBack] = c.named("realtime.response").map((s) => s.metadata);
    expect(greeting).toMatchObject({ category: "greeting", costStatus: "complete", pricesVersion: "2026-12-17", inputTextTokens: 300, inputTextCachedTokens: 400, inputAudioTokens: 200, inputAudioCachedTokens: 100, outputTextTokens: 10, outputAudioTokens: 30, cacheHitPercent: 50 });
    expect(greeting!.costMicroUsd).toBe(Math.round(COST * 1e6));
    expect([tool!.category, readBack!.category]).toEqual(["tool_call", "read_back"]);
    expect(c.values("cost_response_usd", { category: "tool_call", traffic: "synthetic", pricedModel: "gpt-realtime-2.1" })[0]).toBeCloseTo(COST, 12);
    expect(c.values("context_input_tokens")).toEqual([1000, 1000, 1000]);
  });
  it("is added up for the session, per minute and per confirmed question", async () => {
    const t = await call();
    await t.replies(t.line(), { usage: USAGE });
    const c = await end(t), s = sessionFrom({ startedAt: new Date(0).toISOString(), metadata: c.named("voice.session")[0]!.metadata });
    expect(s).toMatchObject({ traffic: "synthetic", responses: 4, confirmedFields: 1, confirmations: 1, reachedEnd: false, sessionId: SESSION });
    // The mocked transcripts carry no usage: the total is a lower bound, not complete.
    expect(s.status).toBe("partial");
    expect(s.usd).toBeCloseTo(4 * COST, 6);
    expect(s.transcriptionUsd).toBeNull(); // not $0
    expect(c.values("cost_session_per_confirmed_usd")[0]).toBeCloseTo(4 * COST, 6);
    expect(c.values("cost_unpriced", { component: "transcription", reason: "missing_usage" }).length).toBe(2);
  });
  it("counts a transcript once, and repeated events not at all", async () => {
    const t = await call();
    await t.starts();
    await t.ev({ type: "input_audio_buffer.speech_stopped", audio_end_ms: 99_900 });
    await t.ev({ type: "input_audio_buffer.committed", item_id: "item_x" });
    const done = { type: "conversation.item.input_audio_transcription.completed", item_id: "item_x", transcript: "Yes.", logprobs: [{ token: "Yes.", logprob: -0.01 }], usage: { type: "tokens", input_tokens: 100, output_tokens: 5, input_token_details: { text_tokens: 60, audio_tokens: 40 } } };
    await t.ev(done);
    await t.ev(done);
    const before = o.collector.values("cost_response_usd").length;
    await t.ev({ type: "response.done", response: { id: "resp_1", status: "completed", output: [], usage: USAGE } });
    expect(o.collector.values("cost_response_usd")).toHaveLength(before);
    const c = await end(t);
    expect(c.values("cost_transcription_usd")).toEqual([(60 * 2.5 + 40 * 6 + 5 * 10) / 1e6]);
  });
  it("shows cancelled replies, and does not call a missing usage free", async () => {
    const t = await call();
    await t.replies("Is that", { status: "cancelled", reason: "turn_detected", heard: "cleared" });
    const c = await end(t), cancelled = c.named("realtime.response").find((s) => s.metadata.status === "cancelled")!.metadata;
    expect(cancelled.costStatus).toBe("unknown");
    expect("costMicroUsd" in cancelled).toBe(false);
    expect(c.values("cost_unpriced", { component: "assistant", reason: "missing_usage" })).toHaveLength(1);
    expect(c.named("voice.session")[0]!.metadata).toMatchObject({ cancelled: 1, costStatus: "partial" });
  });
  it("is unknown for the whole session without a price list", async () => {
    o = observe();
    const r = new VoiceRecorder(o.signals, { sessionId: SESSION, savedApplication: true, model: "gpt-realtime-2.1", transcriptionModel: "gpt-4o-transcribe" }, NO_PRICES);
    r.event({ kind: "session_created" });
    r.event({ kind: "session_ended", reason: "client_end" });
    await settle();
    const m = o.collector.named("voice.session")[0]!.metadata;
    expect(m.costStatus).toBe("unknown");
    expect("costMicroUsd" in m).toBe(false);
    expect(o.collector.values("cost_session_usd")).toEqual([]);
  });
  it("stores no words, and no application ID", async () => {
    const t = await call();
    await t.replies(t.line(), { usage: { ...USAGE, note: "Zebulon Quackenbush" } });
    const c = await end(t);
    for (const word of ["Zebulon", "helping someone", "that's correct", "Welcome"]) expect(c.everything).not.toContain(word);
    const id = "3f0c9a52-1111-4222-8333-444455556666";
    expect(applicationRef(id)).toMatch(/^app_[0-9a-f]{16}$/);
    expect(applicationRef(id)).toBe(applicationRef(id));
    expect(applicationRef(id)).not.toContain(id.slice(0, 8));
  });
});

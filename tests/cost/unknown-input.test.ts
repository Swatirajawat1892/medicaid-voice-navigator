import { afterEach, describe, expect, it } from "vitest";
import { analyse, fitInstructionTokens, repliesFrom } from "@/cost/analysis";
import { DEFAULT_PRICES, estimate, inputUnknown, instructionFit, tooFewTokens } from "@/cost/pricing";
import { costReport, groupOf, sessionFrom } from "@/cost/report";
import { providerUsage } from "@/observability/usage";
import { observe, settle, voiceCall } from "../observability/helpers";

/** TASK-COST-002.1. Input the provider did not or only partly report is unknown: not zero, and never filled in. MOCKED events. */
const RT = "gpt-realtime-2.1";
const event = (usage: unknown) => providerUsage({ type: "response.done", response: { id: "r", usage } })?.usage ?? null;
const numbers = (input: number, output = 20, more = {}) => ({ total_tokens: input + output, input_tokens: input, output_tokens: output, input_token_details: { text_tokens: input, audio_tokens: 0, cached_tokens: 0 }, output_token_details: { text_tokens: output, audio_tokens: 0 }, ...more });

describe("what the provider said, and what it did not", () => {
  it("a reported 0, a missing number and a missing usage stay different things", () => {
    expect(event(numbers(0))).toMatchObject({ inputTokens: 0, outputTokens: 20, totalTokens: 20 });
    expect(estimate(DEFAULT_PRICES, RT, event(numbers(0))).reasons).toEqual(["zero_usage"]);
    expect(event({ output_tokens: 20 })).toBeNull(); // no input_tokens at all: nothing is made of it
    expect(estimate(DEFAULT_PRICES, RT, event(undefined)).reasons).toEqual(["missing_usage"]);
  });
  it("a total that does not fit the parts is noticed", () => {
    const e = estimate(DEFAULT_PRICES, RT, event(numbers(0, 20, { total_tokens: 900 })));
    expect(e.reasons).toEqual(["zero_usage", "total_mismatch"]);
    expect(e.tokens.input_text).toBe(0); // noticed, not repaired
    expect(estimate(DEFAULT_PRICES, RT, event(numbers(600))).reasons).toEqual([]);
  });
  it("less input than the instructions alone need is not believed", () => {
    // Seen in the owner's call of 2026-12-17: 244 and 385 reported, about 484 needed.
    for (const n of [63, 244, 385]) {
      const e = estimate(DEFAULT_PRICES, RT, event(numbers(n)), { instructionCharacters: 2128 });
      expect([e.status, e.reasons, e.range]).toEqual(["partial", ["less_than_instructions"], null]);
      expect(e.usd).toBeCloseTo((n * 4 + 20 * 24) / 1e6, 12); // only what was reported
      expect(inputUnknown(e)).toBe(true);
    }
    for (const n of [446, 484, 900]) expect(estimate(DEFAULT_PRICES, RT, event(numbers(n)), { instructionCharacters: 2128 }).status).toBe("complete");
    expect(estimate(DEFAULT_PRICES, RT, event(numbers(63))).status).toBe("complete"); // without the length nothing can be said
  });
  it("only a model that was measured is judged: the small one is another model", () => {
    const u = event(numbers(63))!;
    expect(tooFewTokens(RT, u, 2128)).toBe(true);
    expect(tooFewTokens(`openai/${RT}-2026-09-01`, u, 2128)).toBe(true);
    for (const model of ["gpt-realtime-2.1-mini", "gpt-realtime-2", "gpt-realtime-3"]) {
      expect(instructionFit(model), model).toBeNull();
      expect(tooFewTokens(model, u, 2128), model).toBeNull();
    }
    expect(estimate(DEFAULT_PRICES, "gpt-realtime-2.1-mini", u, { instructionCharacters: 2128 }).status).toBe("complete");
    expect(estimate(DEFAULT_PRICES, "gpt-realtime-2.1-mini", event(numbers(0)), { instructionCharacters: 2128 }).reasons).toEqual(["zero_usage"]); // needs no measurement
  });
  it("a new model is measured from its own spoken replies, and not from too few", () => {
    const replies = Array.from({ length: 30 }, (_, i) => ({ atMs: i, status: "completed", category: "question", calledTool: false, instructionCharacters: 2000 + i * 40, usage: { ...event(numbers(Math.round(40 + (2000 + i * 40) * 0.3)))!, outputAudio: 50 } }));
    const fit = fitInstructionTokens(replies)!;
    expect(fit.base).toBeCloseTo(40, -1);
    expect(fit.perCharacter).toBeCloseTo(0.3, 2);
    expect(fit.largestError).toBeLessThan(2);
    expect(fitInstructionTokens(replies.slice(0, 19))).toBeNull();
    expect(fitInstructionTokens(replies.map((r) => ({ ...r, instructionCharacters: 2000 })))).toBeNull();
    expect(fitInstructionTokens(replies.map((r) => ({ ...r, calledTool: true })))).toBeNull(); // silent replies are the ones in doubt
  });
});

describe("in telemetry and reports", () => {
  let o: ReturnType<typeof observe> | null = null;
  afterEach(() => { o?.stop(); o = null; });
  async function call() {
    o = observe();
    const t = await voiceCall(o.signals, undefined, { context: "bounded" });
    await t.replies("Welcome. Are you the contact person for this application, an authorized representative, or someone helping to fill it out?", { usage: numbers(700) });
    await t.says("I'm helping someone.");
    await t.replies(null, { tool: ["propose_answer", { value: "helper" }], usage: numbers(0) });
    await t.replies(t.line(), { usage: numbers(90) });
    t.c.record({ kind: "session_ended", reason: "client_end" });
    await settle();
    return o.collector;
  }
  it("the reply says whether nothing or a part was reported, and neither count becomes a context size", async () => {
    const c = await call();
    expect(c.named("realtime.response").map((s) => [s.metadata.inputReported, s.metadata.costStatus, s.metadata.selectedKinds])).toEqual([[undefined, "complete", undefined], ["none", "partial", "user_audio"], ["part", "partial", undefined]]);
    expect(c.values("context_input_tokens")).toEqual([700]);
    expect(c.values("cache_hit_percent")).toEqual([0]);
    expect(c.values("cost_unpriced", { reason: "less_than_instructions" })).toEqual([1]);
    expect(c.named("voice.session")[0]!.metadata).toMatchObject({ inputUnknown: 2, costStatus: "partial" });
  });
  it("the report separates recorded from unknown, and guesses nothing", async () => {
    const c = await call(), s = { ...sessionFrom({ startedAt: "2026-12-17T05:00:00Z", metadata: c.named("voice.session")[0]!.metadata }), traffic: "synthetic" as const };
    expect(groupOf([s]).inputUnknown).toBe(2);
    const text = costReport([s], { title: "x", sessionsPerMonth: 1 });
    expect(text).toContain("UNKNOWN cost: the input of 2 of 3 replies was not or only partly reported. It is missing in every amount below. It is not zero, and not guessed");
    expect(text).toContain("input unknown in 2 replies");
    expect(s.usd).toBeCloseTo((700 * 4 + 90 * 4 + 3 * 20 * 24) / 1e6, 6);
  });
  it("the report says when a model was never measured", () => {
    const session = (model: string) => ({ ...sessionFrom({ startedAt: "2026-12-17T05:00:00Z", metadata: { costStatus: "complete", costMicroUsd: 1000, model } }), traffic: "human" as const });
    expect(costReport([session("gpt-realtime-2.1-mini")], { title: "x", sessionsPerMonth: 1 })).toContain("NOT CHECKED for gpt-realtime-2.1-mini: whether too few input tokens were reported");
    expect(costReport([session(RT)], { title: "x", sessionsPerMonth: 1 })).not.toContain("NOT CHECKED");
  });
  it("calls recorded earlier are judged the same way", () => {
    const at = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 1000).toISOString();
    const reply = (id: string, n: number, input: number) => ({ spanId: id, parentSpanId: "turn", name: "realtime.response", startedAt: at(n), metadata: { status: "completed", trigger: "turn" }, attributes: { resultType: "tool_selection", usage: { inputTokens: input, outputTokens: 10, inputDetails: { text: input, audio: 0, cacheRead: 0 }, outputDetails: { text: 10, audio: 0 } } } });
    const a = analyse(DEFAULT_PRICES, RT, repliesFrom([{ spanId: "p", parentSpanId: "turn", name: "harness.plan_reply", startedAt: at(0) }, { spanId: "c", parentSpanId: "p", name: "context.build", startedAt: at(0), metadata: { step: "answer", contextCharacters: 2128 } }, reply("a", 1, 0), reply("b", 2, 244), reply("c2", 3, 900)]));
    expect(a.all).toMatchObject({ replies: 3, unpriced: 2, inputUnknown: 2 });
  });
});

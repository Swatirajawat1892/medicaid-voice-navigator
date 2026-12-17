import { afterEach, describe, expect, it } from "vitest";
import { loadEnv } from "@/config/env";
import { costReport, sessionFrom } from "@/cost/report";
import { observe, settle, voiceCall } from "../observability/helpers";
import { FIXTURES, measure } from "./comparison";

/** TASK-COST-002. Bounded context in traces, metrics and the cost report; the setting; the comparison. MOCKED provider, SYNTHETIC data. */
let o: ReturnType<typeof observe> | null = null;
afterEach(() => { o?.stop(); o = null; });
const USAGE = { input_tokens: 900, output_tokens: 40, input_token_details: { text_tokens: 860, audio_tokens: 40, cached_tokens: 0 }, output_token_details: { text_tokens: 10, audio_tokens: 30 } };

async function call(context: "full" | "bounded") {
  o = observe();
  const t = await voiceCall(o.signals, undefined, { context });
  await t.replies("Welcome. Are you the contact person for this application, an authorized representative, or someone helping to fill it out?", { usage: USAGE });
  await t.says("I'm helping someone.");
  await t.replies(null, { tool: ["propose_answer", { value: "helper" }], usage: USAGE });
  await t.replies(t.line(), { usage: USAGE });
  await t.says("What did I say earlier?");
  await t.replies(t.line(), { usage: { ...USAGE, input_tokens: 5000, input_token_details: { text_tokens: 4800, audio_tokens: 200, cached_tokens: 0 } } });
  t.c.record({ kind: "session_ended", reason: "client_end" });
  await settle();
  return o.collector;
}

describe("telemetry", () => {
  it("says for each reply what it got to see, and why it was everything", async () => {
    const c = await call("bounded");
    const replies = c.named("realtime.response").map((s) => s.metadata);
    expect(replies.map((m) => [m.selection, m.wholeReason, m.selectedItems])).toEqual([[undefined, undefined, undefined], ["selected", undefined, 1], [undefined, undefined, undefined], ["whole", "asks_about_conversation", undefined]]);
    expect(c.named("voice.session")[0]!.metadata).toMatchObject({ contextMode: "bounded", wholeReplies: 1, wholeReasons: "asks_about_conversation:1", maxInputTokens: 5000 });
    expect(c.values("context_selection", { status: "whole", reason: "asks_about_conversation" })).toEqual([1]);
    expect(c.values("context_items")).toEqual([1]);
    for (const words of ["helping someone", "say earlier"]) expect(c.everything).not.toContain(words);
  });
  it("shows nothing new in full mode except the mode", async () => {
    const c = await call("full");
    expect(c.named("voice.session")[0]!.metadata).toMatchObject({ contextMode: "full", maxInputTokens: 5000 });
    expect(c.values("context_selection")).toEqual([]);
    expect(c.everything).not.toContain("wholeReplies");
  });
  it("compares both modes in the cost report", async () => {
    const session = async (m: "full" | "bounded") => { const c = await call(m); o!.stop(); return { ...sessionFrom({ startedAt: "2026-12-17T05:00:00Z", metadata: c.named("voice.session")[0]!.metadata }), traffic: "human" as const }; };
    const text = costReport([await session("full"), await session("bounded")], { title: "x", sessionsPerMonth: 1 });
    expect(text).toMatch(/context full: 1 sessions, average \$/);
    expect(text).toMatch(/context bounded: 1 sessions, .*largest reported input 5000 tokens; whole conversation in 1 of 4 replies \(asks_about_conversation 1\)/);
  });
});

describe("the setting", () => {
  it("is off unless asked for, and knows no other value", () => {
    expect(loadEnv({}).VOICE_CONTEXT).toBe("full");
    expect(loadEnv({ VOICE_CONTEXT: "bounded" }).VOICE_CONTEXT).toBe("bounded");
    expect(() => loadEnv({ VOICE_CONTEXT: "short" })).toThrow("VOICE_CONTEXT");
  });
});

describe("the comparison", () => {
  it.each(Object.keys(FIXTURES) as (keyof typeof FIXTURES)[])("%s: the same commands, and an input that stays small", async (name) => {
    const [a, b] = [await measure(name, "full"), await measure(name, "bounded")];
    expect(b.commands).toBe(a.commands);
    expect(b.replies).toBe(a.replies);
    expect(b.maxSelected).toBeLessThan(1_500);
    expect(b.lastQuarter).toBeLessThan(b.firstQuarter * 1.3);
    expect(a.lastQuarter).toBeGreaterThan(a.firstQuarter * 2);
    expect(b.usd).toBeLessThan(a.usd * 0.6);
  }, 60_000);
});

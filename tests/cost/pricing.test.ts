import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SessionLedger } from "@/cost/ledger";
import { DEFAULT_PRICES, estimate, loadPrices, NO_PRICES, priceFor } from "@/cost/pricing";
import type { TokenUsage } from "@/observability/types";

/** TASK-COST-001. Invented token counts. */
const usage = (o: Partial<TokenUsage> = {}): TokenUsage => {
  const u = { inputText: 0, inputAudio: 0, cached: 0, cachedAudio: 0, outputText: 0, outputAudio: 0, ...o };
  return { inputTokens: u.inputText + u.inputAudio, outputTokens: u.outputText + u.outputAudio, ...u };
};
const RT = "gpt-realtime-2.1", M = 1_000_000;

describe("prices", () => {
  it("are the list prices read on 2026-12-17", () => {
    expect(DEFAULT_PRICES.version).toBe("2026-12-17");
    expect(priceFor(DEFAULT_PRICES, RT)).toMatchObject({ text: { input: 4, cached: 0.4, output: 24 }, audio: { input: 32, cached: 0.4, output: 64 } });
    expect(priceFor(DEFAULT_PRICES, "gpt-realtime-2.1-mini")).toMatchObject({ text: { input: 0.6, cached: 0.06, output: 2.4 }, audio: { input: 10, cached: 0.3, output: 20 } });
    expect(priceFor(DEFAULT_PRICES, "gpt-4o-transcribe")).toMatchObject({ text: { input: 2.5, output: 10 }, audio: { input: 6 } });
  });
  it("charges every kind of token at its own rate", () => {
    const usd = (u: Partial<TokenUsage>) => estimate(DEFAULT_PRICES, RT, usage(u)).usd;
    expect(usd({ inputText: M })).toBe(4);
    expect(usd({ inputAudio: M })).toBe(32);
    expect(estimate(DEFAULT_PRICES, RT, usage({ inputText: 1, outputText: M })).byLane.output_text).toBe(24);
    expect(estimate(DEFAULT_PRICES, RT, usage({ inputText: 1, outputAudio: M })).byLane.output_audio).toBe(64);
  });
  it("counts cached tokens once, at the cached rate of their kind", () => {
    const e = estimate(DEFAULT_PRICES, "gpt-realtime-2.1-mini", usage({ inputText: 1000, inputAudio: 500, cached: 900, cachedAudio: 300 }));
    expect(e.tokens).toMatchObject({ input_text: 400, input_text_cached: 600, input_audio: 200, input_audio_cached: 300 });
    expect(e.usd).toBeCloseTo((400 * 0.6 + 600 * 0.06 + 200 * 10 + 300 * 0.3) / M, 12);
    expect(e.status).toBe("complete");
  });
  it("prices transcription from its text, audio and output tokens", () => {
    expect(estimate(DEFAULT_PRICES, "gpt-4o-transcribe", usage({ inputText: 7371, inputAudio: 3587, outputText: 1012 })).usd).toBeCloseTo(0.05007, 5);
  });
  it("never turns a missing usage or an unknown model into zero", () => {
    expect(estimate(DEFAULT_PRICES, RT, null)).toMatchObject({ status: "unknown", usd: null, reasons: ["missing_usage"] });
    expect(estimate(DEFAULT_PRICES, "gpt-unheard-of", usage({ inputText: 5 }))).toMatchObject({ status: "unknown", usd: null, reasons: ["unknown_model"] });
    expect(estimate(DEFAULT_PRICES, RT, usage())).toMatchObject({ status: "unknown", usd: null, reasons: ["zero_usage"] });
    expect(estimate(NO_PRICES, RT, usage({ inputText: 5 })).usd).toBeNull();
    expect(priceFor(DEFAULT_PRICES, "constructor")).toBeNull();
  });
  it("says when an amount is only a lower bound", () => {
    expect(estimate(DEFAULT_PRICES, "gpt-4o-transcribe", usage({ inputText: 1000, cached: 500 }))).toMatchObject({ status: "partial", reasons: ["no_price_for_kind"] });
    expect(estimate(DEFAULT_PRICES, RT, usage({ outputText: 20 }))).toMatchObject({ status: "partial", reasons: ["zero_usage"] });
    expect(estimate(DEFAULT_PRICES, RT, { ...usage({ inputText: 10 }), inputTokens: 99 })).toMatchObject({ status: "partial", reasons: ["inconsistent_usage"] });
    // Both cached rates of this model are equal, so the split does not matter. On the small one it does.
    const split = { ...usage({ inputText: 100, cached: 50 }), cacheSplitKnown: false };
    expect(estimate(DEFAULT_PRICES, RT, split).status).toBe("complete");
    expect(estimate(DEFAULT_PRICES, "gpt-realtime-2.1-mini", split).reasons).toEqual(["unknown_cache_split"]);
  });
  it("accepts a dated snapshot and nothing else that looks similar", () => {
    expect(priceFor(DEFAULT_PRICES, `openai/${RT}-2026-09-01`)).toBe(priceFor(DEFAULT_PRICES, RT));
    expect(priceFor(DEFAULT_PRICES, `${RT}-large`)).toBeNull();
  });
  it("can be replaced by a file, and a broken one is an error", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "prices-")), file = path.join(dir, "p.json");
    writeFileSync(file, JSON.stringify({ version: "2027-01-01", models: { "model-x": { text: { input: 1, cached: null, output: 2 }, audio: null, source: "https://example.org/" } } }));
    expect(loadPrices({ COST_PRICES_PATH: file }).version).toBe("2027-01-01");
    writeFileSync(file, JSON.stringify({ version: "2027-01-01", models: { "model-x": { text: { input: -1, cached: null, output: 2 }, audio: null, source: "https://example.org/" } } }));
    expect(() => loadPrices({ COST_PRICES_PATH: file })).toThrow("COST_PRICES_PATH");
    expect(() => loadPrices({ COST_PRICES_PATH: "relative.json" })).toThrow("absolute");
    expect(loadPrices({})).toBe(DEFAULT_PRICES);
  });
});

describe("the ledger of a session", () => {
  const ledger = () => new SessionLedger(DEFAULT_PRICES, { assistant: RT, transcription: "gpt-4o-transcribe" });
  it("counts a response and a transcript once, whatever is reported twice", () => {
    const l = ledger(), r = { id: "r1", usage: usage({ inputText: M }), status: "completed", category: "question" as const };
    expect(l.response(r)?.usd).toBe(4);
    expect(l.response(r)).toBeNull();
    expect(l.response({ ...r, usage: null })).toBeNull();
    l.transcription({ id: "i1", usage: usage({ inputAudio: M }) });
    expect(l.transcription({ id: "i1", usage: usage({ inputAudio: M }) })).toBeNull();
    expect(l.summary()).toMatchObject({ usd: 10, assistantUsd: 4, transcriptionUsd: 6, responses: 1, transcriptions: 1, status: "complete" });
  });
  it("fills in a usage that comes later", () => {
    const l = ledger();
    l.response({ id: "r1", usage: null, status: "completed", category: "question" });
    expect(l.summary()).toMatchObject({ usd: null, status: "unknown", unpriced: 1, assistantUsd: null, transcriptionUsd: 0 });
    l.response({ id: "r1", usage: usage({ inputText: M }), status: "completed", category: "question" });
    expect(l.summary()).toMatchObject({ usd: 4, status: "complete", responses: 1, unpriced: 0 });
  });
  it("adds up cancelled replies, categories, cache and confirmed questions", () => {
    const l = ledger();
    l.response({ id: "a", usage: usage({ inputText: 1000, cached: 500 }), status: "completed", category: "question" });
    l.response({ id: "b", usage: usage({ inputAudio: 1000 }), status: "cancelled", category: "read_back" });
    l.response({ id: "c", usage: null, status: "cancelled", category: "read_back" });
    for (const q of ["a/x", "a/x", "b/x"]) l.confirm(q);
    const s = l.summary();
    expect(s).toMatchObject({ status: "partial", responses: 3, cancelled: 2, unpriced: 1, cacheShare: 0.25, confirmedFields: 2, reasons: ["missing_usage"] });
    expect(s.cancelledUsd).toBeCloseTo(0.032, 10);
    expect(s.byCategory.read_back).toMatchObject({ responses: 2 });
  });
});

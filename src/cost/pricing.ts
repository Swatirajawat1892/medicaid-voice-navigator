import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { TokenUsage } from "../observability/types";

/**
 * List prices and what a token count costs. Every amount made here is an
 * ESTIMATE from list prices: discounts, taxes, free credits and rounding of the
 * provider are unknown. Only the provider's billing is the real amount.
 */
const usd = z.number().min(0).max(100_000);
const Lane = z.object({ input: usd, cached: usd.nullable(), output: usd.nullable() }).strict();
const Model = z.object({ text: Lane, audio: Lane.nullable(), source: z.url() }).strict();
export const PriceCatalogSchema = z.object({
  /** Goes into every stored estimate, so that old ones stay explainable after a price change. */
  version: z.string().regex(/^\d{4}-\d{2}-\d{2}(\.\d{1,3})?$/),
  models: z.record(z.string().regex(/^[a-z0-9][a-z0-9.-]{1,60}$/), Model),
}).strict();
export type PriceCatalog = z.infer<typeof PriceCatalogSchema>;

const page = (model: string) => `https://developers.openai.com/api/docs/models/${model}`;
/** USD per one million tokens, read from the pages below on 2026-12-17. New prices: change them, the date and the test. */
export const DEFAULT_PRICES: PriceCatalog = {
  version: "2026-12-17",
  models: {
    "gpt-realtime-2.1": { text: { input: 4, cached: 0.4, output: 24 }, audio: { input: 32, cached: 0.4, output: 64 }, source: page("gpt-realtime-2.1") },
    "gpt-realtime-2.1-mini": { text: { input: 0.6, cached: 0.06, output: 2.4 }, audio: { input: 10, cached: 0.3, output: 20 }, source: page("gpt-realtime-2.1-mini") },
    "gpt-4o-transcribe": { text: { input: 2.5, cached: null, output: 10 }, audio: { input: 6, cached: null, output: null }, source: page("gpt-4o-transcribe") },
    "gpt-4o-mini-transcribe": { text: { input: 1.25, cached: null, output: 5 }, audio: { input: 3, cached: null, output: null }, source: page("gpt-4o-mini-transcribe") },
    "gpt-4o-mini-tts": { text: { input: 0.6, cached: null, output: null }, audio: { input: 0, cached: null, output: 12 }, source: page("gpt-4o-mini-tts") },
    "gpt-5.4-mini": { text: { input: 0.75, cached: 0.075, output: 4.5 }, audio: null, source: page("gpt-5.4-mini") },
  },
};

/** COST_PRICES_PATH: another catalog as JSON, for negotiated or newer prices. A broken file is an error, never silently the default. */
export function loadPrices(source: Record<string, string | undefined> = process.env): PriceCatalog {
  const file = source.COST_PRICES_PATH;
  if (!file) return DEFAULT_PRICES;
  if (!path.isAbsolute(file)) throw new Error("COST_PRICES_PATH must be an absolute path.");
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new Error("COST_PRICES_PATH is not a readable JSON file.");
  }
  const r = PriceCatalogSchema.safeParse(raw);
  if (!r.success) throw new Error(`COST_PRICES_PATH: ${r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  return r.data;
}

/** With it every amount is "unknown", which is right when the price file is wrong. */
export const NO_PRICES: PriceCatalog = { version: "0000-00-00", models: {} };

/** "gpt-realtime-2.1-2026-09-01" costs what "gpt-realtime-2.1" costs. Nothing else is guessed. */
export function priceFor(prices: PriceCatalog, model: string): z.infer<typeof Model> | null {
  const name = model.replace(/^openai\//, "");
  for (const n of [name, name.replace(/-\d{4}-\d{2}-\d{2}$/, "")]) if (Object.hasOwn(prices.models, n)) return prices.models[n]!;
  return null;
}

export const LANES = ["input_text", "input_text_cached", "input_audio", "input_audio_cached", "output_text", "output_audio"] as const;
export type LaneName = (typeof LANES)[number];
export type Reason = "missing_usage" | "unknown_model" | "no_price_for_kind" | "inconsistent_usage" | "zero_usage" | "unknown_cache_split" | "less_than_instructions" | "total_mismatch";
/**
 * OpenAI often reports no input, or only a part of it, for replies without speech: tool calls and cancelled replies
 * (60 of 92 on 2026-12-16, none of 363 spoken ones; docs/COST_ENGINEERING.md). A reply has at least its instructions
 * as input. How many tokens they need was measured for each model by itself: another model may count differently, so
 * without an entry nothing is doubted, and reports say that this was not checked. Used to doubt a count, never to
 * replace one. New entries come from `fitInstructionTokens` (analysis.ts) and spoken replies of that model.
 */
export interface InstructionFit { base: number; perCharacter: number; /** Largest error seen, with a reserve. */ error: number }
export const INSTRUCTION_FITS: Readonly<Record<string, InstructionFit>> = {
  // 155 spoken replies of 2026-12-17, largest error 38 tokens.
  "gpt-realtime-2.1": { base: 13, perCharacter: 0.2211, error: 50 },
};
/** Exactly this model or a dated snapshot of it. "gpt-realtime-2.1-mini" is another model. */
export function instructionFit(model: string): InstructionFit | null {
  const name = model.replace(/^openai\//, "");
  for (const n of [name, name.replace(/-\d{4}-\d{2}-\d{2}$/, "")]) if (Object.hasOwn(INSTRUCTION_FITS, n)) return INSTRUCTION_FITS[n]!;
  return null;
}
/** Null: cannot be said, because the model was never measured or the length is not known. */
export function tooFewTokens(model: string, u: TokenUsage, instructionCharacters: number | undefined): boolean | null {
  const fit = instructionFit(model);
  if (!fit || instructionCharacters === undefined) return null;
  return u.inputTokens > 0 && u.inputTokens < fit.base + instructionCharacters * fit.perCharacter - fit.error;
}
/** The input of the reply is not known, whatever number was reported. */
export const inputUnknown = (e: Pick<Estimate, "reasons">): boolean => e.reasons.some((r) => r === "missing_usage" || r === "zero_usage" || r === "less_than_instructions");

/** In order of how little is known. */
export const COST_STATUS = ["complete", "uncertain", "partial", "unknown"] as const;
export interface Estimate {
  /**
   * complete: everything that was reported has a price.
   * uncertain: the cached tokens were not split into text and audio. `usd` assumes a split, `range` has all possible ones.
   * partial: only the known parts. How far the real amount is off, and in which direction, is not known.
   * unknown: no amount at all, and never zero.
   */
  status: (typeof COST_STATUS)[number];
  usd: number | null;
  /** Lowest and highest amount at these prices. Null if that cannot be said. */
  range: readonly [number, number] | null;
  reasons: Reason[];
  tokens: Record<LaneName, number>;
  byLane: Record<LaneName, number>;
}
const none = () => Object.fromEntries(LANES.map((l) => [l, 0])) as Record<LaneName, number>;

/** Splits the counts into lanes that do not overlap. The provider counts cached tokens inside the input tokens. */
export function lanesOf(u: TokenUsage, cachedAudio = assumedCachedAudio(u)): Record<LaneName, number> {
  const cachedText = Math.max(0, u.cached - cachedAudio);
  return { input_text: Math.max(0, u.inputText - cachedText), input_text_cached: cachedText, input_audio: Math.max(0, u.inputAudio - cachedAudio), input_audio_cached: cachedAudio, output_text: u.outputText, output_audio: u.outputAudio };
}
/** How many of the cached tokens can have been audio: no more than there was audio, and the rest must fit into the text. */
const possibleCachedAudio = (u: TokenUsage): readonly [number, number] => {
  const high = Math.min(u.cached, u.inputAudio);
  return [Math.min(high, Math.max(0, u.cached - u.inputText)), high];
};
/** Without a reported split: the same share as in the whole input. An assumption, which is why there is a range. */
function assumedCachedAudio(u: TokenUsage): number {
  if (u.cacheSplit !== "unknown") return u.cachedAudio;
  const [low, high] = possibleCachedAudio(u), input = u.inputText + u.inputAudio;
  return input ? Math.min(high, Math.max(low, Math.round((u.cached * u.inputAudio) / input))) : 0;
}

export function estimate(prices: PriceCatalog, model: string, u: TokenUsage | null, o: { /** Length of the reply's instructions, if known. */ instructionCharacters?: number | undefined } = {}): Estimate {
  if (!u) return { status: "unknown", usd: null, range: null, reasons: ["missing_usage"], tokens: none(), byLane: none() };
  const p = priceFor(prices, model), tokens = lanesOf(u);
  if (!p) return { status: "unknown", usd: null, range: null, reasons: ["unknown_model"], tokens, byLane: none() };
  const reasons = new Set<Reason>();
  const rate: Record<LaneName, number | null> = {
    input_text: p.text.input, input_text_cached: p.text.cached, output_text: p.text.output,
    input_audio: p.audio?.input ?? null, input_audio_cached: p.audio?.cached ?? null, output_audio: p.audio?.output ?? null,
  };
  const priced = (t: Record<LaneName, number>) => Object.fromEntries(LANES.map((l) => {
    if (t[l] > 0 && rate[l] === null) reasons.add("no_price_for_kind");
    return [l, (t[l] * (rate[l] ?? 0)) / 1e6];
  })) as Record<LaneName, number>;
  const add = (b: Record<LaneName, number>) => LANES.reduce((n, l) => n + b[l], 0);
  const byLane = priced(tokens), sum = add(byLane);
  // The parts must add up, or something is counted twice or not at all.
  if (u.inputText + u.inputAudio !== u.inputTokens || u.outputText + u.outputAudio !== u.outputTokens || u.cached > u.inputTokens || u.cachedAudio > u.cached || u.cachedAudio > u.inputAudio) reasons.add("inconsistent_usage");
  // Seen for cancelled and for silent replies (2026-12-16 and -17): there was input, but the provider reports none.
  if (u.inputTokens === 0) reasons.add("zero_usage");
  if (tooFewTokens(model, u, o.instructionCharacters)) reasons.add("less_than_instructions");
  if (u.totalTokens !== undefined && u.totalTokens !== u.inputTokens + u.outputTokens) reasons.add("total_mismatch");
  let range: readonly [number, number] = [sum, sum];
  if (u.cacheSplit && u.cached > 0) {
    // The amount changes evenly with the split, so the two extremes are the lowest and the highest amount.
    const ends = u.cacheSplit === "unknown"
      ? possibleCachedAudio(u).map((a) => add(priced(lanesOf(u, a))))
      : [0, u.cached].map((a) => add(priced({ ...tokens, input_text_cached: u.cached - a, input_audio_cached: a })));
    range = [Math.min(...ends), Math.max(...ends)];
    if (range[1] - range[0] > 1e-12) reasons.add("unknown_cache_split");
  }
  if (reasons.size === 0) return { status: "complete", usd: sum, range, reasons: [], tokens, byLane };
  if (reasons.size === 1 && reasons.has("unknown_cache_split")) return { status: "uncertain", usd: sum, range, reasons: [...reasons], tokens, byLane };
  // Nothing known at all is not "free".
  return { status: sum > 0 ? "partial" : "unknown", usd: sum > 0 ? sum : null, range: null, reasons: [...reasons], tokens, byLane };
}

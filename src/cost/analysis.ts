import type { TokenUsage } from "../observability/types";
import { categoryOf } from "./ledger";
import { estimate, type Estimate, inputUnknown, LANES, type LaneName, type PriceCatalog } from "./pricing";
import { money } from "./report";

/** One reply of a recorded call. Numbers and fixed words only. */
export interface Reply { atMs: number; usage: TokenUsage | null; status: string; category: string; calledTool: boolean; instructionCharacters?: number | undefined }

type Span = { name: string; startedAt: string; spanId: string; parentSpanId?: string | null; metadata?: Record<string, unknown> | null; attributes?: Record<string, unknown> | null };
/** Works for calls recorded before costs were: their spans have the token counts, only without the split of the cached part. */
export function repliesFrom(spans: readonly Span[]): Reply[] {
  const one = [...new Map(spans.map((s) => [s.spanId, s])).values()];
  const at = (s: Span) => Date.parse(s.startedAt);
  const contextOf = (r: Span) => {
    const plan = one.filter((s) => s.name === "harness.plan_reply" && s.parentSpanId === r.parentSpanId && at(s) <= at(r) + 5).sort((a, b) => at(b) - at(a))[0];
    const m = plan && one.find((s) => s.name === "context.build" && s.parentSpanId === plan.spanId)?.metadata;
    return { step: typeof m?.step === "string" ? m.step : null, characters: typeof m?.contextCharacters === "number" ? m.contextCharacters : undefined };
  };
  return one.filter((s) => s.name === "realtime.response").map((s) => {
    const u = s.attributes?.usage as { inputTokens: number; outputTokens: number; inputDetails?: Record<string, number>; outputDetails?: Record<string, number> } | undefined, m = s.metadata ?? {};
    const n = (k: string) => (typeof m[k] === "number" ? (m[k] as number) : undefined);
    const calledTool = s.attributes?.resultType === "tool_selection", cached = u?.inputDetails?.cacheRead ?? 0, cachedAudio = n("inputAudioCachedTokens");
    const usage: TokenUsage | null = u ? {
      inputTokens: u.inputTokens, outputTokens: u.outputTokens, cached, cachedAudio: cachedAudio ?? 0, ...(cached > 0 && m.costStatus === "uncertain" ? { cacheSplit: "unknown" as const } : cachedAudio === undefined && cached > 0 ? { cacheSplit: "cached_only" as const } : {}),
      inputText: (u.inputDetails?.text ?? 0) + cached - (cachedAudio ?? 0), inputAudio: (u.inputDetails?.audio ?? 0) + (cachedAudio ?? 0),
      outputText: u.outputDetails?.text ?? 0, outputAudio: u.outputDetails?.audio ?? 0,
    } : null;
    const { step, characters } = contextOf(s);
    return { atMs: at(s), usage, instructionCharacters: characters, status: String(m.status ?? "unknown"), calledTool, category: typeof m.category === "string" ? m.category : categoryOf({ trigger: String(m.trigger ?? ""), step, calledTool }) };
  }).sort((a, b) => a.atMs - b.atMs);
}

/** A reply with more input than this saw the conversation. One without gets about 600 tokens of instructions (measured 2026-12-17). */
export const HISTORY_TOKENS = 1500;
/** Assumed input of a reply that sees only the latest turn. Not measured. */
export const LATEST_TURN = { text: 1100, audio: 60 };

/**
 * How many tokens instructions need, from replies that had nothing else as input: spoken, completed, without audio or
 * tools. For a new model. Null: fewer than 20 such replies, or all of about the same length.
 */
export function fitInstructionTokens(replies: readonly Reply[]): { base: number; perCharacter: number; largestError: number; replies: number } | null {
  const xs = replies.filter((r) => r.usage && r.usage.outputAudio > 0 && r.status === "completed" && !r.calledTool && r.usage.inputAudio === 0 && r.usage.inputTokens > 0 && r.usage.inputTokens <= HISTORY_TOKENS && r.instructionCharacters !== undefined).map((r) => [r.instructionCharacters!, r.usage!.inputTokens] as const);
  const mean = (i: 0 | 1) => xs.reduce((n, x) => n + x[i], 0) / xs.length, mx = mean(0), my = mean(1), spread = xs.reduce((n, x) => n + (x[0] - mx) ** 2, 0);
  if (xs.length < 20 || Math.sqrt(spread / xs.length) < 50) return null;
  const perCharacter = xs.reduce((n, x) => n + (x[0] - mx) * (x[1] - my), 0) / spread, base = my - perCharacter * mx;
  return { base, perCharacter, largestError: Math.max(...xs.map(([c, t]) => Math.abs(t - base - c * perCharacter))), replies: xs.length };
}

interface Part { replies: number; usd: number; unpriced: number; /** Input not or only partly reported. */ inputUnknown: number; inputTokens: number; cachedTokens: number }
export interface Analysis {
  all: Part;
  byLane: Record<LaneName, number>;
  byCategory: Record<string, Part>;
  byStatus: Record<string, Part>;
  withHistory: Part;
  withoutHistory: Part;
  /** Five minutes each. */
  overTime: (Part & { fromMinute: number; averageHistoryInput: number | null })[];
}
export function analyse(prices: PriceCatalog, model: string, replies: readonly Reply[]): Analysis {
  const xs = replies.map((r) => ({ ...r, cost: estimate(prices, model, r.usage, { instructionCharacters: r.instructionCharacters }) }));
  const part = (ys: readonly (Reply & { cost: Estimate })[]): Part => ({
    replies: ys.length, usd: ys.reduce((n, y) => n + (y.cost.usd ?? 0), 0), unpriced: ys.filter((y) => y.cost.status !== "complete").length, inputUnknown: ys.filter((y) => inputUnknown(y.cost)).length,
    inputTokens: ys.reduce((n, y) => n + (y.usage?.inputTokens ?? 0), 0), cachedTokens: ys.reduce((n, y) => n + (y.usage?.cached ?? 0), 0),
  });
  const by = (f: (r: Reply) => string) => Object.fromEntries([...new Set(xs.map(f))].map((k) => [k, part(xs.filter((x) => f(x) === k))]));
  const history = (r: Reply) => (r.usage?.inputTokens ?? 0) > HISTORY_TOKENS, start = xs[0]?.atMs ?? 0, slot = (r: Reply) => Math.floor((r.atMs - start) / 300_000);
  const overTime = [...new Set(xs.map(slot))].map((s) => {
    const mine = xs.filter((x) => slot(x) === s), h = part(mine.filter(history));
    return { fromMinute: s * 5, ...part(mine), averageHistoryInput: h.replies ? Math.round(h.inputTokens / h.replies) : null };
  });
  return {
    all: part(xs), byLane: Object.fromEntries(LANES.map((l) => [l, xs.reduce((n, x) => n + x.cost.byLane[l], 0)])) as Record<LaneName, number>,
    byCategory: by((r) => r.category), byStatus: by((r) => r.status), withHistory: part(xs.filter(history)), withoutHistory: part(xs.filter((x) => !history(x))), overTime,
  };
}

/** The same replies, priced as if. Arithmetic on a recorded call, not a measurement: another model or less history may need other replies. */
export function whatIf(prices: PriceCatalog, model: string, replies: readonly Reply[], o: { latestTurnOnly?: boolean } = {}): number {
  return replies.reduce((n, r) => {
    const u = r.usage;
    if (!u) return n;
    const less = o.latestTurnOnly && u.inputTokens > HISTORY_TOKENS;
    return n + (estimate(prices, model, less ? { ...u, inputTokens: LATEST_TURN.text + LATEST_TURN.audio, inputText: LATEST_TURN.text, inputAudio: LATEST_TURN.audio, cached: 0, cachedAudio: 0, cacheSplit: undefined } : u).usd ?? 0);
  }, 0);
}

export function analysisText(a: Analysis): string {
  const row = (name: string, p: Part) => `  ${name.padEnd(20)} ${String(p.replies).padStart(4)} replies  ${money(p.usd).padStart(8)}${p.unpriced ? `  (${p.unpriced} incomplete)` : ""}`;
  return [
    "Replies only, without transcription. ESTIMATE from list prices and reported tokens, not the provider's bill.",
    ...(a.all.inputUnknown ? [`UNKNOWN: the input of ${a.all.inputUnknown} replies was not or only partly reported. Its cost is missing below. It is not zero, and not guessed.`] : []),
    row("all", a.all), `  from the cache: ${a.all.inputTokens ? ((100 * a.all.cachedTokens) / a.all.inputTokens).toFixed(1) : "-"}% of the input tokens`,
    "By price:", ...LANES.filter((l) => a.byLane[l] > 0).map((l) => `  ${l.padEnd(20)} ${money(a.byLane[l])}`),
    `By history (more than ${HISTORY_TOKENS} input tokens):`, row("with history", a.withHistory), row("without", a.withoutHistory),
    "By purpose:", ...Object.entries(a.byCategory).sort((x, y) => y[1].usd - x[1].usd).map(([k, p]) => row(k, p)),
    "By status:", ...Object.entries(a.byStatus).map(([k, p]) => row(k, p)),
    "Over time:", ...a.overTime.map((t) => `${row(`minute ${t.fromMinute}-${t.fromMinute + 5}`, t)}  average input with history: ${t.averageHistoryInput ?? "-"}`),
  ].join("\n");
}

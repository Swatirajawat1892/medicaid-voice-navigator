import type { TokenUsage } from "../observability/types";
import { type Estimate, estimate, inputUnknown, LANES, type LaneName, type PriceCatalog, type Reason } from "./pricing";

/** What a reply was for. A reply that calls a tool is "tool_call", whatever question it belongs to. */
export const CATEGORIES = ["greeting", "question", "read_back", "tool_call", "clarification", "closing", "other"] as const;
export type Category = (typeof CATEGORIES)[number];
export const TRAFFIC = ["human", "synthetic", "unlabelled"] as const;
export type Traffic = (typeof TRAFFIC)[number];

export function categoryOf(r: { trigger: string; step: string | null; calledTool: boolean }): Category {
  if (r.calledTool) return "tool_call";
  if (r.trigger === "greeting") return "greeting";
  if (r.trigger === "clarify" || r.trigger === "resume") return "clarification";
  if (r.step === "confirm" || r.step === "review") return "read_back";
  if (r.step === "answer" || r.step === "add" || r.step === "more") return "question";
  return r.step === "done" ? "closing" : "other";
}

export interface Summary {
  /** Null if nothing at all could be priced. With status "partial" only what is known: the real amount differs by an unknown sum. */
  usd: number | null;
  status: Estimate["status"];
  /** Lowest and highest amount, if everything is known except how cached tokens were split. */
  range: readonly [number, number] | null;
  /** These three: null if there were some, but none with an amount. 0 only if there were none. */
  assistantUsd: number | null;
  transcriptionUsd: number | null;
  cancelledUsd: number | null;
  responses: number;
  cancelled: number;
  failed: number;
  transcriptions: number;
  /** Replies and transcriptions without a complete price. */
  unpriced: number;
  reasons: Reason[];
  tokens: Record<LaneName, number>;
  /** Share of the assistant's input tokens that came from the cache; null without input. */
  cacheShare: number | null;
  byCategory: Partial<Record<Category, { responses: number; usd: number }>>;
  confirmedFields: number;
  /** Replies whose input was not or only partly reported. Its cost is unknown and in no amount. */
  inputUnknown: number;
  /** The largest input of one reply. */
  maxInputTokens: number;
}

interface Entry { estimate: Estimate; category: Category | null; status: string }

/**
 * The estimated cost of one voice session. Every reply and every transcript
 * counts once, whatever is reported twice. Only numbers and provider IDs; the
 * IDs stay in memory.
 */
export class SessionLedger {
  private readonly responses = new Map<string, Entry>();
  private readonly transcripts = new Map<string, Entry>();
  private readonly confirmed = new Set<string>();

  constructor(private readonly prices: PriceCatalog, private readonly models: { assistant: string; transcription: string }) {}
  get version(): string {
    return this.prices.version;
  }

  /** Null: already counted. A missing usage may still be filled in once. */
  response(r: { id: string; usage: TokenUsage | null; status: string; category: Category; instructionCharacters?: number | undefined }): Estimate | null {
    return this.add(this.responses, r.id, { estimate: estimate(this.prices, this.models.assistant, r.usage, { instructionCharacters: r.instructionCharacters }), category: r.category, status: r.status });
  }
  transcription(t: { id: string; usage: TokenUsage | null }): Estimate | null {
    return this.add(this.transcripts, t.id, { estimate: estimate(this.prices, this.models.transcription, t.usage), category: null, status: "completed" });
  }
  private add(to: Map<string, Entry>, id: string, e: Entry): Estimate | null {
    const before = to.get(id);
    if (before && (!before.estimate.reasons.includes("missing_usage") || e.estimate.reasons.includes("missing_usage"))) return null;
    to.set(id, before ? { ...e, category: before.category ?? e.category, status: before.status } : e);
    return e.estimate;
  }
  /** A question counts once, however often its answer was corrected. */
  confirm(question: string): void {
    this.confirmed.add(question);
  }

  summary(): Summary {
    const replies = [...this.responses.values()], transcripts = [...this.transcripts.values()], all = [...replies, ...transcripts];
    const sum = (es: readonly Entry[]) => es.reduce((n, e) => n + (e.estimate.usd ?? 0), 0);
    const part = (es: readonly Entry[]) => (es.length > 0 && es.every((e) => e.estimate.usd === null) ? null : sum(es));
    const tokens = Object.fromEntries(LANES.map((l) => [l, replies.reduce((n, e) => n + e.estimate.tokens[l], 0)])) as Record<LaneName, number>;
    const cached = tokens.input_text_cached + tokens.input_audio_cached, input = cached + tokens.input_text + tokens.input_audio;
    const unpriced = all.filter((e) => e.estimate.status !== "complete").length, priced = all.some((e) => e.estimate.usd !== null);
    const has = (s: Estimate["status"]) => all.some((e) => e.estimate.status === s);
    const status = !priced ? "unknown" : has("partial") || has("unknown") ? "partial" : has("uncertain") ? "uncertain" : "complete";
    const byCategory: Summary["byCategory"] = {};
    for (const e of replies) {
      const c = (byCategory[e.category!] ??= { responses: 0, usd: 0 });
      c.responses++;
      c.usd += e.estimate.usd ?? 0;
    }
    return {
      usd: priced ? sum(all) : null, status,
      range: status === "complete" || status === "uncertain" ? [all.reduce((n, e) => n + e.estimate.range![0], 0), all.reduce((n, e) => n + e.estimate.range![1], 0)] : null,
      assistantUsd: part(replies), transcriptionUsd: part(transcripts), cancelledUsd: part(replies.filter((e) => e.status === "cancelled")),
      responses: replies.length, cancelled: replies.filter((e) => e.status === "cancelled").length, failed: replies.filter((e) => ["failed", "incomplete"].includes(e.status)).length, transcriptions: transcripts.length,
      unpriced, reasons: [...new Set(all.flatMap((e) => e.estimate.reasons))], tokens, cacheShare: input ? cached / input : null, byCategory, confirmedFields: this.confirmed.size,
      inputUnknown: replies.filter((e) => inputUnknown(e.estimate)).length,
      maxInputTokens: Math.max(0, ...replies.map((e) => e.estimate.tokens.input_text + e.estimate.tokens.input_text_cached + e.estimate.tokens.input_audio + e.estimate.tokens.input_audio_cached)),
    };
  }
}

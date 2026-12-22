import { TRAFFIC, type Traffic } from "./ledger";
import { COST_STATUS, type Estimate, instructionFit, LANES, type LaneName } from "./pricing";
import type { LedgerLine } from "./budget";

/** One voice session as its trace describes it. Null: not known. Never 0 instead. */
export interface SessionCost {
  sessionId: string;
  startedAt: string;
  durationMs: number | null;
  model: string;
  traffic: Traffic;
  /** not_measured: recorded before costs were recorded. */
  status: Estimate["status"] | "not_measured";
  usd: number | null;
  /** Only for status "uncertain". */
  range?: readonly [number, number] | null;
  transcriptionUsd: number | null;
  cancelledUsd: number | null;
  responses: number | null;
  cancelled: number | null;
  recoveries: number | null;
  confirmations: number | null;
  confirmedFields: number | null;
  reachedEnd: boolean;
  applicationRef: string | null;
  cacheHitPercent: number | null;
  contextMode?: "full" | "bounded";
  maxInputTokens?: number | null;
  /** Replies whose input the provider did not or only partly report. */
  inputUnknown?: number | null;
  /** Bounded context: replies that got the whole conversation, and why. */
  wholeReplies?: number | null;
  wholeReasons?: string | null;
  pricesVersion: string | null;
  tokens: Record<LaneName, number> | null;
  /** Reasoning effort as configured, if one was sent. */
  effort?: string | null;
  /** From the end of the user's speech to the first sound of the reply, once per turn. Null: not recorded. */
  latencyP50Ms?: number | null;
  latencyP90Ms?: number | null;
  /** Replies that failed, and errors the provider reported. */
  failed?: number | null;
  providerErrors?: number | null;
}

const LANE_KEYS: Record<LaneName, string> = {
  input_text: "inputTextTokens", input_text_cached: "inputTextCachedTokens", input_audio: "inputAudioTokens",
  input_audio_cached: "inputAudioCachedTokens", output_text: "outputTextTokens", output_audio: "outputAudioTokens",
};
/** Reads the `voice.session` span that Mastra stored. */
export function sessionFrom(span: { startedAt: string; endedAt?: string | null; metadata?: Record<string, unknown> | null }): SessionCost {
  const m = span.metadata ?? {};
  const num = (k: string) => (typeof m[k] === "number" ? (m[k] as number) : null), word = (k: string) => (typeof m[k] === "string" ? (m[k] as string) : null);
  const usd = (k: string) => { const n = num(k); return n === null ? null : n / 1e6; };
  const status = word("costStatus"), traffic = word("traffic");
  const ms = num("durationMs") ?? (span.endedAt ? Date.parse(span.endedAt) - Date.parse(span.startedAt) : null);
  return {
    sessionId: word("sessionId") ?? "unknown", startedAt: span.startedAt, durationMs: ms, model: word("model") ?? "unknown",
    traffic: (TRAFFIC as readonly string[]).includes(traffic ?? "") ? (traffic as Traffic) : "unlabelled",
    status: (COST_STATUS as readonly string[]).includes(status ?? "") ? (status as Estimate["status"]) : "not_measured",
    range: usd("costLowMicroUsd") !== null && usd("costHighMicroUsd") !== null ? [usd("costLowMicroUsd")!, usd("costHighMicroUsd")!] : null,
    usd: status ? usd("costMicroUsd") : null, transcriptionUsd: usd("transcriptionMicroUsd"), cancelledUsd: usd("cancelledMicroUsd"),
    responses: num("responses"), cancelled: num("cancelled"), recoveries: num("recoveries"), confirmations: num("confirmations"), confirmedFields: num("confirmedFields"),
    reachedEnd: m.reachedEnd === true, applicationRef: word("applicationRef"), cacheHitPercent: num("cacheHitPercent"), contextMode: word("contextMode") === "bounded" ? "bounded" : "full", maxInputTokens: num("maxInputTokens"), inputUnknown: num("inputUnknown"), wholeReplies: num("wholeReplies"), wholeReasons: word("wholeReasons"), pricesVersion: word("pricesVersion"),
    effort: word("reasoningEffort"), latencyP50Ms: num("latencyP50Ms"), latencyP90Ms: num("latencyP90Ms"), failed: num("failed"), providerErrors: num("providerErrors"),
    tokens: status ? (Object.fromEntries(LANES.map((l) => [l, num(LANE_KEYS[l]) ?? 0])) as Record<LaneName, number>) : null,
  };
}

/** Between the two nearest values, so that p50 of two sessions is their middle. Null without values. */
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const v = [...values].sort((a, b) => a - b), at = (v.length - 1) * p, low = Math.floor(at);
  return v[low]! + (v[Math.min(low + 1, v.length - 1)]! - v[low]!) * (at - low);
}

export interface Group {
  sessions: number;
  /** Sessions with an amount. Every figure below is made from these. */
  priced: number;
  /** Of these, incomplete: something in them has no price, and nobody can say how much that is. */
  partial: number;
  /** Replies in them whose input was not or only partly reported. */
  inputUnknown: number;
  /** Of these, resting on an assumed split of the cached tokens. */
  uncertain: number;
  /** Lowest and highest total. Null if a session is incomplete. */
  range: readonly [number, number] | null;
  /** Without any amount. Not part of averages and totals. */
  unpriced: number;
  totalUsd: number | null;
  averageUsd: number | null;
  p50Usd: number | null;
  p90Usd: number | null;
  perMinuteUsd: number | null;
  perConfirmedFieldUsd: number | null;
  transcriptionUsd: number | null;
  cancelledUsd: number | null;
  minutes: number;
  responses: number;
  cancelled: number;
  recoveries: number;
  confirmations: number;
  confirmedFields: number;
  /** Cached share of all input tokens of the replies. */
  cacheShare: number | null;
}
const total = (xs: readonly SessionCost[], f: (s: SessionCost) => number | null) => xs.reduce((n, s) => n + (f(s) ?? 0), 0);
const known = (xs: readonly SessionCost[], f: (s: SessionCost) => number | null) => (xs.some((s) => f(s) !== null) ? total(xs, f) : null);

export function groupOf(all: readonly SessionCost[]): Group {
  const xs = all.filter((s) => s.usd !== null), amounts = xs.map((s) => s.usd!);
  const usd = xs.length ? amounts.reduce((a, b) => a + b, 0) : null;
  const timed = xs.filter((s) => (s.durationMs ?? 0) > 0), minutes = total(timed, (s) => s.durationMs) / 60_000, fields = total(xs, (s) => s.confirmedFields);
  const lane = (...ls: LaneName[]) => xs.reduce((n, s) => n + ls.reduce((m, l) => m + (s.tokens?.[l] ?? 0), 0), 0);
  const input = lane("input_text", "input_text_cached", "input_audio", "input_audio_cached");
  return {
    sessions: all.length, priced: xs.length, partial: xs.filter((s) => s.status === "partial").length, uncertain: xs.filter((s) => s.status === "uncertain").length, inputUnknown: total(xs, (s) => s.inputUnknown ?? null),
    range: xs.length && xs.every((s) => s.status === "complete" || s.range) ? [xs.reduce((n, s) => n + (s.range?.[0] ?? s.usd!), 0), xs.reduce((n, s) => n + (s.range?.[1] ?? s.usd!), 0)] : null, unpriced: all.length - xs.length,
    totalUsd: usd, averageUsd: usd === null ? null : usd / xs.length, p50Usd: percentile(amounts, 0.5), p90Usd: percentile(amounts, 0.9),
    perMinuteUsd: minutes > 0 ? total(timed, (s) => s.usd) / minutes : null, perConfirmedFieldUsd: usd !== null && fields > 0 ? usd / fields : null,
    transcriptionUsd: known(xs, (s) => s.transcriptionUsd), cancelledUsd: known(xs, (s) => s.cancelledUsd), minutes,
    responses: total(xs, (s) => s.responses), cancelled: total(xs, (s) => s.cancelled), recoveries: total(xs, (s) => s.recoveries), confirmations: total(xs, (s) => s.confirmations), confirmedFields: fields,
    cacheShare: input ? lane("input_text_cached", "input_audio_cached") / input : null,
  };
}

/**
 * An application is complete here when a call reached the end of its
 * questions. All its calls count, also the ones before. Without an amount for
 * every call there is no honest amount for the application.
 */
export function completedApplications(sessions: readonly SessionCost[]): { completed: number; priced: number; averageUsd: number | null; incomplete: boolean } {
  const by = new Map<string, SessionCost[]>();
  for (const s of sessions) if (s.applicationRef) by.set(s.applicationRef, [...(by.get(s.applicationRef) ?? []), s]);
  const done = [...by.values()].filter((xs) => xs.some((s) => s.reachedEnd)), priced = done.filter((xs) => xs.every((s) => s.usd !== null));
  return { completed: done.length, priced: priced.length, averageUsd: priced.length ? priced.flat().reduce((n, s) => n + s.usd!, 0) / priced.length : null, incomplete: priced.flat().some((s) => s.status === "partial") };
}

export const paidTestUsd = (lines: readonly LedgerLine[], since: Date) => {
  const last = new Map<string, LedgerLine>();
  for (const l of lines) if (Date.parse(l.at) >= since.getTime() && last.get(l.id)?.state !== "done") last.set(l.id, l);
  const out: Partial<Record<LedgerLine["component"], number>> = {};
  for (const l of last.values()) out[l.component] = (out[l.component] ?? 0) + l.usd;
  return out;
};

/** Null is "unknown", so that a missing price can never be read as free. */
export const money = (usd: number | null): string => (usd === null ? "unknown" : usd !== 0 && Math.abs(usd) < 0.1 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(2)}`);
const percent = (share: number | null) => (share === null ? "unknown" : `${(share * 100).toFixed(1)}%`);

export interface ReportOptions {
  title: string;
  /** Assumed volume, for the projection. */
  sessionsPerMonth: number;
  paidTests?: Partial<Record<LedgerLine["component"], number>>;
}
export function costReport(sessions: readonly SessionCost[], o: ReportOptions): string {
  const lines = [o.title, "ESTIMATES from list prices and the token counts the provider reported. Not the provider's bill.", ""];
  if (sessions.length === 0) lines.push("No voice sessions in this period.");
  for (const t of TRAFFIC) {
    const mine = sessions.filter((s) => s.traffic === t);
    if (mine.length === 0) continue;
    const g = groupOf(mine), done = completedApplications(mine), low = g.partial ? " (incomplete)" : g.uncertain ? " (uncertain)" : "";
    lines.push(`${{ human: "PEOPLE", synthetic: "AUTOMATED TESTS (synthetic caller)", unlabelled: "NOT LABELLED (ended before the page reported, or recorded earlier)" }[t]}: ${g.sessions} session${g.sessions === 1 ? "" : "s"}`);
    if (g.unpriced) lines.push(`  without any amount: ${g.unpriced} (in no figure below)`);
    if (g.partial) lines.push(`  incomplete: ${g.partial} of ${g.priced} (some usage was missing or has no price; the amounts show only what is known)`);
    if (g.inputUnknown) lines.push(`  UNKNOWN cost: the input of ${g.inputUnknown} of ${g.responses} replies was not or only partly reported. It is missing in every amount below. It is not zero, and not guessed`);
    if (g.uncertain) lines.push(`  uncertain: ${g.uncertain} of ${g.priced} (cached tokens were not split into text and audio)${g.range ? `; total between ${money(g.range[0])} and ${money(g.range[1])}` : ""}`);
    if (g.priced) {
      lines.push(
        `  total ${money(g.totalUsd)}${low}; per session: average ${money(g.averageUsd)}, p50 ${money(g.p50Usd)}, p90 ${money(g.p90Usd)} (n=${g.priced}${g.priced < 10 ? ", too few for a p90" : ""})`,
        `  per minute ${money(g.perMinuteUsd)} (${g.minutes.toFixed(1)} min); per confirmed question ${g.confirmedFields ? money(g.perConfirmedFieldUsd) : "-"} (${g.confirmedFields})`,
        `  per completed application ${done.priced ? `${money(done.averageUsd)}${done.incomplete ? " (incomplete)" : ""} (n=${done.priced})` : "-"}${done.completed > done.priced ? `; ${done.completed - done.priced} completed without a full amount` : ""}`,
        `  replies ${g.responses}, cancelled ${g.cancelled} (${money(g.cancelledUsd)} known), repeated ${g.recoveries}, confirmations by voice ${g.confirmations}`,
        `  transcription ${money(g.transcriptionUsd)}; input from the cache ${percent(g.cacheShare)}`,
        `  projection: ${o.sessionsPerMonth} such sessions a month = ${money(g.averageUsd! * o.sessionsPerMonth)}${low} (average times an assumed volume)`,
      );
      for (const mode of ["full", "bounded"] as const) {
        const xs = mine.filter((s) => (s.contextMode ?? "full") === mode && s.usd !== null);
        if (xs.length === 0 || (mode === "full" && xs.length === g.priced)) continue;
        const x = groupOf(xs), all = completedApplications(xs), reasons = new Map<string, number>();
        for (const s of xs) for (const [, k, n] of (s.wholeReasons ?? "").matchAll(/(\w+):(\d+)/g)) reasons.set(k!, (reasons.get(k!) ?? 0) + Number(n));
        lines.push(`  context ${mode}: ${x.priced} sessions, average ${money(x.averageUsd)}, per confirmed question ${money(x.perConfirmedFieldUsd)}, per completed application ${all.priced ? money(all.averageUsd) : "-"}, ${x.inputUnknown ? `input unknown in ${x.inputUnknown} replies, ` : ""}largest reported input ${Math.max(0, ...xs.map((s) => s.maxInputTokens ?? 0)) || "unknown"} tokens${mode === "bounded" ? `; whole conversation in ${total(xs, (s) => s.wholeReplies ?? null)} of ${x.responses} replies${reasons.size ? ` (${[...reasons].map(([k, n]) => `${k} ${n}`).join(", ")})` : ""}` : ""}`);
      }
      const models = [...new Set(mine.filter((s) => s.usd !== null).map((s) => s.model))];
      const unmeasured = models.filter((m) => instructionFit(m) === null);
      if (unmeasured.length) lines.push(`  NOT CHECKED for ${unmeasured.join(", ")}: whether too few input tokens were reported. It was never measured for this model, so more input may be unknown`);
      for (const m of models) { const x = groupOf(mine.filter((s) => s.model === m)); lines.push(`  model ${m}: ${money(x.totalUsd)} in ${x.priced}, average ${money(x.averageUsd)}`); }
    }
    lines.push("");
  }
  const versions = [...new Set(sessions.map((s) => s.pricesVersion).filter((v) => v !== null))];
  if (versions.length) lines.push(`Price list: ${versions.join(", ")}`);
  if (o.paidTests && Object.keys(o.paidTests).length) {
    lines.push("", "PAID TEST SCRIPTS, own estimates by time (they overlap with the automated sessions above, so do not add them up):");
    for (const [k, v] of Object.entries(o.paidTests)) lines.push(`  ${k}: ${money(v)}`);
  }
  return lines.join("\n").trimEnd();
}

/**
 * One line per call, newest first, people before automated tests: what a person testing the application wants to see after a
 * call. ESTIMATES from list prices; latency from the end of the user's speech to the first sound of the reply.
 */
export function callsTable(sessions: readonly SessionCost[]): string {
  if (sessions.length === 0) return "No voice sessions in this period.";
  const label: Record<Traffic, string> = { human: "PEOPLE (your own calls)", synthetic: "AUTOMATED TESTS (synthetic caller)", unlabelled: "NOT LABELLED" };
  const sum = (t: Record<LaneName, number> | null, ...k: LaneName[]) => (t ? k.reduce((n, x) => n + t[x], 0) : null);
  const lines: string[] = [];
  for (const traffic of TRAFFIC) {
    const mine = sessions.filter((s) => s.traffic === traffic).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    if (!mine.length) continue;
    lines.push(`${label[traffic]}: ${mine.length} call${mine.length === 1 ? "" : "s"}`, "  started (UTC)     min  configuration                          replies  errors  latency p50/p90   tokens in/out    cost");
    for (const s of mine) {
      const config = `${s.model}${s.effort ? `, ${s.effort}` : ""}, ${s.contextMode ?? "full"}`;
      const errors = (s.failed ?? 0) + (s.providerErrors ?? 0);
      const latency = s.latencyP50Ms != null ? `${s.latencyP50Ms}/${s.latencyP90Ms} ms` : "-";
      const tokens = s.tokens ? `${sum(s.tokens, "input_text", "input_text_cached", "input_audio", "input_audio_cached")}/${sum(s.tokens, "output_text", "output_audio")}` : "-";
      const cost = s.usd === null ? "unknown" : `${money(s.usd)}${s.status === "complete" ? "" : ` (${s.status})`}`;
      lines.push(`  ${s.startedAt.slice(0, 16).replace("T", " ")}  ${((s.durationMs ?? 0) / 60_000).toFixed(1).padStart(4)}  ${config.padEnd(38)} ${String(s.responses ?? "-").padStart(7)}  ${String(errors).padStart(6)}  ${latency.padEnd(16)}  ${tokens.padEnd(15)}  ${cost}`);
    }
    lines.push("");
  }
  return lines.join("\n").trimEnd();
}

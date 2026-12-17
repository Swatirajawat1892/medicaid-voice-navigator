import type { ApplicationView } from "../../src/core/application/view";
import type { Config } from "./benchmark.mjs";
import type { CallerResult, Scenario } from "./live-scenarios.mjs";

export interface TimelineEvent { seq?: number; atMs?: number; responseId?: string | undefined; parts?: string | undefined; kind: string; status?: string | undefined; reason?: string | undefined; code?: string | undefined; toolName?: string | undefined; sinceSpeechStoppedMs?: number | undefined }
/** usd: null if unknown, never 0 for that. Without transcription. */
export interface Extra { ms: number; turns: number; replies: number; usd: number | null }
export function extraOf(run: Pick<Run, "result" | "timeline">, costOf?: (responseId: string | undefined) => number | null): Extra | null;
export function malformedOf(timeline: readonly TimelineEvent[]): string[];
export interface Run {
  kind: "live" | "mocked" | "rehearsed"; configName: string; config: Config; scenario: string; at: string;
  /** Version of src, forms and the test scripts. */
  code: string; codeDirty: boolean;
  /** SCENARIOS_VERSION. Missing: 1. */
  scenarios?: number;
  /** inputFingerprint. */
  input: string;
  /** Only live, and required there. runner: "finished", or why it did not finish. */
  reconciliation?: { ok: boolean; why?: string } | null; missingReferences?: string[]; failedChecks?: string[]; runner?: string;
  session?: string | null; effective?: { model: string; effort: string } | null; revisions?: { revision: number; type: string; what: string | null }[]; changes?: string[];
  /** What the help of the caller took. Missing or null: not measured. */
  extra?: Extra | null;
  seconds: number; result: CallerResult; error: string | null; timeline: readonly TimelineEvent[]; notVerified: string[]; ended: boolean;
  /** Null: nothing is known about the cost. Never 0. */
  cost: { usd: number | null; status: string; inputUnknown: number | null; tokens: Record<string, number> | null; transcriptionUsd?: number | null } | null;
}
export const MIN_RUNS: number;
export function inputFingerprint(scenario: Scenario, view: ApplicationView, audio: Readonly<Record<string, string>>): string;
export function notPlayed(scenario: Scenario): CallerResult;
export interface Metrics {
  completed: boolean; expected: number; correct: number; firstAttempt: number | null; recovered: number | null; requestRepeats: number | null; answersToQuestions: number | null; malformed: string[]; extra: Extra | null; toolCalls: number; toolCallsDone: number; rejectedProposals: number; rejectedWhy: string[]; confirmationsAsked: number; readBacks: number; saved: number;
  repeats: number; denials: number; clarifications: number; fallbacks: number; latencies: number[]; transient: string[]; saves: string[];
}
export function metricsOf(run: Run): Metrics;
export function failures(run: Run): string[];
export interface Summary {
  kind: string; configName: string; runs: number; completed: number; expected: number; correct: number; firstAttempt: number | null; recovered: number | null; requestRepeats: number | null; answersToQuestions: number | null; malformed: string[]; extraMs: number | null; extraReplies: number | null; extraUsd: number | null; version: number; wrongSaves: number; toolCalls: number; toolCallsDone: number; rejectedProposals: number; transient: number;
  confirmationsAsked: number; saved: number; repeats: number; clarifications: number; fallbacks: number; medianMs: number | null; p90Ms: number | null; latencies: number; tokens: Record<string, number>;
  usd: number | null; perConfirmed: number | null; per30Minutes: number | null; withoutCost: number; incompleteCost: number; inputUnknown: number; scenarios: Record<string, string>; failed: { scenario: string; at: string; why: string[] }[]; verdict: string;
}
export function summarize(runs: readonly Run[]): Summary;
export function assertComparable(a: readonly Run[], b: readonly Run[]): keyof Config;

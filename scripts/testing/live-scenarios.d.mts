import type { ApplicationCommand } from "../../src/core/application/commands";
import type { ApplicationView } from "../../src/core/application/view";

export interface Access { view(): Promise<ApplicationView>; command(c: ApplicationCommand): Promise<{ candidateId?: string; recordId?: string }> }
export interface Step { say?: string; answer?: boolean; cut?: string; noise?: boolean; silence?: boolean; edit?: { key: string; raw: unknown }; model?: [string, unknown | ((instructions: string) => unknown)][]; confirmed?: string[]; request?: { what: string; answer?: string; model?: [string, unknown][] }; spell?: { name: string; field: string }; adds?: Record<string, { group: string; parent?: string; field?: string; value?: string }> }
export interface Scenario { title: string; minutes: number; start: "empty" | "example"; known(view: ApplicationView): Record<string, string | undefined>; needs: string[]; setup(o: Access): Promise<void>; steps: Step[]; pending: RegExp[] }
export const SCENARIOS: Readonly<Record<"references" | "correction" | "address" | "spelling" | "people" | "yes_no" | "group" | "interruption" | "manual" | "long" | "thirty", Scenario>>;
export const SCENARIOS_VERSION: number;
export function spellingReply(heard: string, name: string): { say: string; help: boolean } | null;
export function spellingPhrases(name: string): string[];
export const COVERAGE: Readonly<Record<string, keyof typeof SCENARIOS>>;
export function put(o: Access, key: string, raw: unknown): Promise<void>;
export function keepOnly(o: Access, wanted: (key: string) => boolean): Promise<void>;
/** One row of application_events. */
export interface HistoryEvent { type: string; fieldId: string | null; recordId: string | null; revision: number }
export interface Findings { saves: string[]; missing: string[]; transient: string[] }
export interface Judge {
  readonly ids: ReadonlyMap<string, string>; readonly last: Findings;
  keyFor(name: string): string;
  waiting(wanted: readonly string[], v: ApplicationView): { missing: string[]; wrong: string[] };
  revisions(events: readonly HistoryEvent[]): { revision: number; type: string; what: string | null }[];
  changes(v: ApplicationView): string[];
  pending(name: string, v: ApplicationView): boolean;
  accuracy(v: ApplicationView, first?: ReadonlySet<string>): { expected: number; correct: number; firstAttempt: number };
  step(step: Step, after: ApplicationView, events: readonly HistoryEvent[]): string[];
}
export function createJudge(scenario: Scenario, before: ApplicationView): Judge;
export const CALLER_LIMITS: { repeatsPerStep: number; repeats: number; requests: number; spelling: number };
export interface CallerAccess {
  say(step: Step, cut?: string): Promise<{ interrupted?: boolean } | void>; noise(): Promise<unknown>; silence(): Promise<number>; edit(key: string, raw: unknown): Promise<unknown>;
  view(): Promise<ApplicationView>; history(): Promise<readonly HistoryEvent[]>; focus(): Promise<string | null>; mark(): number;
  /** The assistant's last spoken words, as the caller heard them. */
  heard(): Promise<string>;
}
export interface CallerResult {
  steps: number; turns: number; repeats: number; denials: number;
  /** Since version 2 of the scenarios. */
  requestRepeats?: number; answersToQuestions?: number;
  /** Numbers of the events between which the caller said more than the script. */
  help?: [number, number][];
  /** Since version 3: what was said in a spelling dialogue, going on and finishing, and to help. */
  spellingTurns?: number; spellingHelp?: number; confirmationsAsked: number; saves: string[]; missing: string[]; transient: string[]; problems: string[]; finished: boolean; accuracy: { expected: number; correct: number; /** Not measured before version 2. */ firstAttempt?: number };
}
export function createCaller(scenario: Scenario, judge: Judge, io: CallerAccess, o?: { onStep?: (step: Step, found: Findings) => void; onWrong?: (why: string) => void }): { readonly current: Step; run(): Promise<void>; result(): Promise<CallerResult> };
type Event = { kind: string; status?: string | undefined; reason?: string | undefined; code?: string | undefined; items?: string | undefined; model?: string | undefined; effort?: string | undefined };
export function mustStop(e: Event): string | null;
export function acceptedKinds(timeline: readonly Event[]): Set<string>;
export function notShown(scenario: Scenario, timeline: readonly Event[], context?: "full" | "bounded"): string[];
export function usageNumbers(u: unknown, depth?: number): Record<string, unknown> | null;
export interface Reconciliation {
  matched: number; differences: { id: string; field: string; provider: unknown; recorded: unknown }[]; notSent: string[];
  onlyProvider: string[]; onlyRecorded: string[]; withoutUsage: string[]; repeated: string[]; unidentified: number; ok: boolean;
}
export function reconcileUsage(provider: readonly { id?: string | undefined; usage: unknown }[], recorded: readonly Record<string, unknown>[]): Reconciliation;

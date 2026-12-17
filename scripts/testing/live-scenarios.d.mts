import type { ApplicationCommand } from "../../src/core/application/commands";
import type { ApplicationView } from "../../src/core/application/view";

export interface Access { view(): Promise<ApplicationView>; command(c: ApplicationCommand): Promise<{ candidateId?: string; recordId?: string }> }
export interface Step { say: string; model?: [string, unknown | ((instructions: string) => unknown)][]; confirmed?: string[]; adds?: Record<string, { group: string; parent?: string; field?: string; value?: string }> }
export interface Scenario { title: string; minutes: number; start: "empty" | "example"; known(view: ApplicationView): Record<string, string | undefined>; needs: string[]; setup(o: Access): Promise<void>; steps: Step[]; pending: RegExp[] }
export const SCENARIOS: Readonly<Record<"references" | "correction" | "address" | "spelling" | "people", Scenario>>;
export function put(o: Access, key: string, raw: unknown): Promise<void>;
export function keepOnly(o: Access, wanted: (key: string) => boolean): Promise<void>;
/** One row of application_events. */
export interface HistoryEvent { type: string; fieldId: string | null; recordId: string | null; revision: number }
export interface Judge { readonly ids: ReadonlyMap<string, string>; step(step: Pick<Step, "say" | "adds" | "confirmed">, after: ApplicationView, events: readonly HistoryEvent[]): string[] }
export function createJudge(scenario: Scenario, before: ApplicationView): Judge;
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

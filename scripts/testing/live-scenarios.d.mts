import type { ApplicationCommand } from "../../src/core/application/commands";
import type { ApplicationView } from "../../src/core/application/view";

export interface Access { view(): Promise<ApplicationView>; command(c: ApplicationCommand): Promise<{ candidateId?: string; recordId?: string }> }
export interface Step { say: string; model?: [string, unknown | ((instructions: string) => unknown)][]; confirmed?: string[]; people?: string[] }
export interface Scenario { title: string; minutes: number; start: "empty" | "example"; needs: string[]; setup(o: Access): Promise<void>; steps: Step[]; pending: RegExp[] }
export const SCENARIOS: Readonly<Record<"references" | "correction" | "address" | "spelling" | "people", Scenario>>;
export function put(o: Access, key: string, raw: unknown): Promise<void>;
export function keepOnly(o: Access, wanted: (key: string) => boolean): Promise<void>;
export function valuesOf(view: ApplicationView, which: "confirmed" | "pending"): Map<string, string>;
export function wrongSaves(scenario: Scenario, step: Step, before: ApplicationView, after: ApplicationView): string[];
type Event = { kind: string; status?: string | undefined; reason?: string | undefined; code?: string | undefined; items?: string | undefined };
export function mustStop(e: Event): string | null;
export function acceptedKinds(timeline: readonly Event[]): Set<string>;
export function notShown(scenario: Scenario, timeline: readonly Event[]): string[];
export function usageNumbers(u: unknown, depth?: number): Record<string, unknown> | null;

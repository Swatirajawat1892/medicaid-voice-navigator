import type { PriceCatalog } from "../../src/cost/pricing";
export interface Config { model: string; effort: string | null; context: "full" | "bounded"; input: "audio" | "text" }
export const VARIABLES: readonly (keyof Config)[];
export const CONFIGS: Readonly<Record<string, Config>>;
export const ORDER: readonly string[];
export const COMPARISONS: readonly (readonly [string, string])[];
export function variant(name: string, change: Partial<Config>): Config;
export function differences(a: Config, b: Config): (keyof Config)[];
export function comparedVariable(a: Config, b: Config): keyof Config;
export function settingsFor(c: Config): Record<string, string>;
export function notVerified(c: Config, events: readonly { kind: string; status?: string | undefined; code?: string | undefined; model?: string | undefined; effort?: string | undefined }[]): string[];
export function configOf(name: string): Config | null;
export function reservePerMinute(model: string, prices: PriceCatalog, limit?: number): number;

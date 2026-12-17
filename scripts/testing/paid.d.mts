import type { spawnSync } from "node:child_process";

type Env = Record<string, string | undefined>;
export const PAID_SCRIPTS: Readonly<Record<string, string>>;
export function problem(name: string | undefined, args: readonly string[]): string | null;
export function planStep(file: string, args?: readonly string[]): string[];
export function liveEnv(shell: Env, dotenv: Env): Env;
export function run(name: string | undefined, args: readonly string[], o?: { env?: Env; dotenv?: () => Env; spawn?: typeof spawnSync }): number;

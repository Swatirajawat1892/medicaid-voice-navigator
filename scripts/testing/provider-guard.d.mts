type Env = Record<string, string | undefined>;
export function isKey(name: string): boolean;
export function emptyKeys<T extends Env>(env: T): T;
export function isLocal(host: string): boolean;
export function refused(host: string): Error;
export function guardActive(): boolean;
export function guardedEnv(env: Env): boolean;
export function activateGuard(): void;

import type { Run } from "./benchmark-measure.mjs";
export function codeVersion(): { code: string; codeDirty: boolean };
export function saveRun(run: Run, root?: string): string;
export function updateRun(file: string, run: Run): void;
export function loadRuns(root?: string): Run[];

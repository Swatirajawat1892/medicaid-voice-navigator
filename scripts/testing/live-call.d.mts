export interface Call { start(): void; halt(why: string): void; end(): Promise<boolean>; readonly stopped: string | null }
export function createCall(o: { minutes: number; hangUp: () => unknown; isOver: () => unknown; settle: () => void; onStop?: (why: string) => void; marginMs?: number }): Call;
export function outcome(o: { rehearse: boolean; wanted: number; done: number; results: readonly { ok: boolean }[]; crashed?: string | null }): { code: number; text: string };

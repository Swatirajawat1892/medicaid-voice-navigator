export interface Call { start(): void; halt(why: string): void; end(): Promise<boolean>; readonly stopped: string | null }
export function callEnded(session: { timeline?: readonly { kind: string }[] } | null | undefined): boolean;
export function createCall(o: { minutes: number; hangUp: () => unknown; isOver: () => unknown; settle: (over: boolean) => void; onStop?: (why: string) => void; marginMs?: number }): Call;
export interface SessionEntry { kind: "provider_session"; status: string; code: string; model: string; effort: string }
export function reportedSession(o: { reports: () => Promise<readonly { model?: string | null; effort?: string | null }[]> | readonly { model?: string | null; effort?: string | null }[]; compare: (session: unknown) => { model: string | null; reasoningEffort: string | null; modelAgreement: string; effortAgreement: string }; ask: () => unknown; waitMs?: number; sleep?: (ms: number) => Promise<unknown>; now?: () => number }): Promise<SessionEntry | null>;
export function outcome(o: { rehearse: boolean; wanted: number; done: number; results: readonly { ok: boolean }[]; crashed?: string | null }): { code: number; text: string };

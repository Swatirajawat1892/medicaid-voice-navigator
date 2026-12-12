import type { ApplicationState, ExecutionEvent, SessionRecord, TrustedScope } from "./types";

/**
 * Persistence boundary. TASK-002 ships an in-memory adapter; TASK-003 replaces
 * it with PostgreSQL. `transact` must be atomic per session: the callback runs
 * against a private draft, and the draft is committed only if the callback
 * returns without throwing.
 */
export interface ApplicationStateRepository {
  createSession(scope: TrustedScope, fieldIds: string[]): Promise<ApplicationState>;
  getState(sessionId: string): Promise<ApplicationState | undefined>;
  listEvents(sessionId: string, limit: number): Promise<ExecutionEvent[]>;
  transact<T>(sessionId: string, fn: (draft: SessionRecord) => T): Promise<T>;
  /** Append an event outside a transaction (pre-transaction rejections). */
  appendEvent(sessionId: string, event: ExecutionEvent): Promise<void>;
  deleteSession(sessionId: string): Promise<void>;
}

export class SessionNotFoundError extends Error {
  constructor() {
    super("SESSION_NOT_FOUND");
    this.name = "SessionNotFoundError";
  }
}

export const MAX_EVENTS_PER_SESSION = 200;

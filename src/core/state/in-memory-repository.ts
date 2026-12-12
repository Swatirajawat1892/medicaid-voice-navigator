import {
  type ApplicationStateRepository,
  MAX_EVENTS_PER_SESSION,
  SessionNotFoundError,
} from "./repository";
import type { ApplicationState, ExecutionEvent, SessionRecord, TrustedScope } from "./types";

/**
 * Session-scoped in-memory adapter (TASK-002 only; lost on restart).
 * Atomicity: callbacks are synchronous and run on a structured clone, so no
 * other operation can interleave between read, validate and commit.
 */
export class InMemoryApplicationStateRepository implements ApplicationStateRepository {
  private readonly records = new Map<string, SessionRecord>();

  constructor(private readonly now: () => Date = () => new Date()) {}

  async createSession(scope: TrustedScope, fieldIds: string[]): Promise<ApplicationState> {
    if (this.records.has(scope.sessionId)) throw new Error("SESSION_EXISTS");
    const state: ApplicationState = {
      sessionId: scope.sessionId,
      applicationId: scope.applicationId,
      actorId: scope.actorId,
      version: 0,
      answers: Object.fromEntries(
        fieldIds.map((fieldId) => [
          fieldId,
          { fieldId, status: "unanswered" as const, proposed: null, confirmed: null },
        ]),
      ),
      proposalHistory: [],
      updatedAt: this.now().toISOString(),
    };
    this.records.set(scope.sessionId, { state, idempotency: {}, events: [] });
    return structuredClone(state);
  }

  async getState(sessionId: string): Promise<ApplicationState | undefined> {
    const record = this.records.get(sessionId);
    return record ? structuredClone(record.state) : undefined;
  }

  async listEvents(sessionId: string, limit: number): Promise<ExecutionEvent[]> {
    const record = this.records.get(sessionId);
    return record ? structuredClone(record.events.slice(-limit)) : [];
  }

  async transact<T>(sessionId: string, fn: (draft: SessionRecord) => T): Promise<T> {
    const current = this.records.get(sessionId);
    if (!current) throw new SessionNotFoundError();
    const draft = structuredClone(current);
    const result = fn(draft); // throws => nothing committed
    if (result instanceof Promise) throw new Error("transact callback must be synchronous");
    draft.events = draft.events.slice(-MAX_EVENTS_PER_SESSION);
    this.records.set(sessionId, draft);
    return result;
  }

  async appendEvent(sessionId: string, event: ExecutionEvent): Promise<void> {
    const record = this.records.get(sessionId);
    if (!record) return;
    record.events.push(structuredClone(event));
    record.events = record.events.slice(-MAX_EVENTS_PER_SESSION);
  }

  async deleteSession(sessionId: string): Promise<void> {
    this.records.delete(sessionId);
  }
}

import type { RemovalImpact } from "../form-engine";
import type { ApplicationCommand, CommandCode } from "./commands";
import type { ExecutionContext } from "./execution-context";
import type { ApplicationView } from "./view";

/**
 * Server-side boundary around stored applications. Callers are already
 * authenticated; every operation still checks that this actor may use this
 * application. TASK-003D (voice, Mastra) is meant to use the same interface.
 *
 * A pending value may be restored long after it was proposed. Nothing here
 * treats that as consent: confirming always needs a new `confirm` command that
 * names the candidate, so a new voice session has to ask again.
 */
export type ApplicationStatus = "draft" | "in_review" | "archived";

/** A verified browser session. */
export interface BrowserActor {
  /** Opaque ID of the verified session. Never the credential. */
  sessionId: string;
  voiceBindingId?: undefined;
}
/**
 * A voice session bound to one application of a browser session. Obtained only
 * by redeeming a grant; checked again in the database on every operation.
 */
export interface VoiceActor {
  sessionId: string;
  voiceBindingId: string;
}
export type Actor = BrowserActor | VoiceActor;

export interface ApplicationSummary {
  applicationId: string;
  status: ApplicationStatus;
  createdAt: string;
  updatedAt: string;
  /** Null when the stored form version cannot be opened by this release. */
  title: string | null;
  progress: { required: number; confirmed: number } | null;
}

export interface LoadedApplication {
  applicationId: string;
  status: ApplicationStatus;
  updatedAt: string;
  view: ApplicationView;
}

/** Codes a caller can act on. `view` is always the current, authorized state. */
export type ExecuteResult =
  | { ok: true; view: ApplicationView; candidateId?: string; recordId?: string; /** This command had already been applied; nothing was done again. */ replayed: boolean }
  | { ok: false; code: CommandCode | "STALE_REVISION" | "COMMAND_ID_REUSED" | "ARCHIVED"; needsClarification: boolean; view: ApplicationView };

/** NOT_PERMITTED: this kind of actor or channel may not do this at all. */
export type RepositoryErrorCode = "NOT_FOUND" | "NOT_PERMITTED" | "INVALID_REQUEST" | "REQUEST_ID_REUSED" | "UNSUPPORTED_SCHEMA_VERSION" | "INVALID_STATE" | "DATABASE_UNAVAILABLE" | "DATABASE_BUSY" | "DATABASE_NOT_READY" | "INTERNAL";

export type CommandStatus = { applied: false } | { applied: true; candidateId?: string; recordId?: string };

/** Safe to report: the message never contains SQL, connection details or answers. */
export class RepositoryError extends Error {
  constructor(public readonly code: RepositoryErrorCode, options?: ErrorOptions) {
    super(code, options);
    this.name = "RepositoryError";
  }
}

export interface ApplicationRepository {
  /** The same requestId from the same actor returns the application it created the first time; with different input it is refused. */
  create(actor: Actor, input: { requestId: string; start: "empty" | "example" }): Promise<LoadedApplication>;
  /** Not archived, newest change first. */
  list(actor: Actor): Promise<ApplicationSummary[]>;
  /** NOT_FOUND also when it exists but belongs to somebody else. */
  load(actor: Actor, applicationId: string): Promise<LoadedApplication>;
  /** The current revision only. Cheap: lets a voice session notice a change made on screen without loading everything. */
  revision(actor: Actor, applicationId: string): Promise<number>;
  /**
   * `context` must match the actor: typed for a browser session, voice for a
   * voice binding, emr for either. Leaving it out means typed, and is refused
   * for a voice binding, so spoken input can never be recorded as typed.
   */
  execute(actor: Actor, applicationId: string, request: { commandId: string; expectedRevision: number; command: ApplicationCommand }, context?: ExecutionContext): Promise<ExecuteResult>;
  /**
   * The current state, and whether one earlier command was applied. Waits for
   * a command that is still running, so the answer fits the returned view.
   */
  reconcile(actor: Actor, applicationId: string, commandId: string): Promise<LoadedApplication & { command: CommandStatus }>;
  previewRemoval(actor: Actor, applicationId: string, recordId: string): Promise<RemovalImpact | null>;
  /** Kept in the database, no longer listed or editable. Repeating it is harmless. */
  archive(actor: Actor, applicationId: string): Promise<void>;
}

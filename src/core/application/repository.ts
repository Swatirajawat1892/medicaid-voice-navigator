import type { RemovalImpact } from "@/core/form-engine";
import type { ApplicationCommand, CommandCode } from "./commands";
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

export interface Actor {
  /** Opaque ID of the verified session. Never the credential. */
  sessionId: string;
}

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

export type RepositoryErrorCode = "NOT_FOUND" | "UNSUPPORTED_SCHEMA_VERSION" | "INVALID_STATE" | "DATABASE_UNAVAILABLE" | "DATABASE_BUSY" | "DATABASE_NOT_READY" | "INTERNAL";

/** Safe to report: the message never contains SQL, connection details or answers. */
export class RepositoryError extends Error {
  constructor(public readonly code: RepositoryErrorCode, options?: ErrorOptions) {
    super(code, options);
    this.name = "RepositoryError";
  }
}

export interface ApplicationRepository {
  /** The same requestId from the same actor returns the application it created the first time. */
  create(actor: Actor, input: { requestId: string; start: "empty" | "example" }): Promise<LoadedApplication>;
  /** Not archived, newest change first. */
  list(actor: Actor): Promise<ApplicationSummary[]>;
  /** NOT_FOUND also when it exists but belongs to somebody else. */
  load(actor: Actor, applicationId: string): Promise<LoadedApplication>;
  execute(actor: Actor, applicationId: string, request: { commandId: string; expectedRevision: number; command: ApplicationCommand }): Promise<ExecuteResult>;
  previewRemoval(actor: Actor, applicationId: string, recordId: string): Promise<RemovalImpact | null>;
  /** Kept in the database, no longer listed or editable. Repeating it is harmless. */
  archive(actor: Actor, applicationId: string): Promise<void>;
}

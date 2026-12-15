import type { RemovalImpact } from "@/core/form-engine";
import type { ApplicationSummary, CommandStatus, ExecuteResult, LoadedApplication, RepositoryErrorCode } from "./repository";

/** Wire format shared by the API and the browser store. Types only: nothing from the server reaches the browser bundle. */
export type ApiErrorCode = RepositoryErrorCode | "NO_SESSION" | "INVALID_REQUEST" | "CROSS_ORIGIN" | "TOO_LARGE" | "DATABASE_NOT_CONFIGURED";
export interface ApiError {
  error: { code: ApiErrorCode };
}
export interface ListResponse {
  applications: ApplicationSummary[];
}
export type ApplicationResponse = LoadedApplication;
export type ExecuteResponse = ExecuteResult;
/** Answer to GET /:id?commandId=...: the current state and whether that command was applied. */
export type ReconcileResponse = LoadedApplication & { command: CommandStatus };
/** The grant is for starting one voice session. Send it in a request body, never in a URL, and do not store it. */
export interface VoiceGrantResponse {
  grant: string;
  expiresInSeconds: number;
}
export interface RemovalPreviewResponse {
  impact: RemovalImpact | null;
}

import type { RemovalImpact } from "@/core/form-engine";
import type { ApplicationSummary, ExecuteResult, LoadedApplication, RepositoryErrorCode } from "./repository";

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
export interface RemovalPreviewResponse {
  impact: RemovalImpact | null;
}

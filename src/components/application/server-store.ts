import type { ApiError, ApplicationResponse, ExecuteResponse, ListResponse, ReconcileResponse, RemovalPreviewResponse, VoiceGrantResponse } from "@/core/application/api-types";
import type { ApplicationSummary } from "@/core/application/repository";
import { type ApplicationStore, type StoreCode, StoreError } from "@/core/application/store";

/**
 * Browser side of the saved application. Holds no answers and no credentials:
 * the session is an HttpOnly cookie that scripts cannot read.
 */
const BASE = "/api/applications";
const TIMEOUT_MS = 15_000;

const toStoreCode = (code: ApiError["error"]["code"] | undefined): StoreCode => {
  switch (code) {
    case "NOT_FOUND": case "NO_SESSION": case "UNSUPPORTED_SCHEMA_VERSION": return code;
    case "CROSS_ORIGIN": return "WRONG_ADDRESS";
    default: return "UNAVAILABLE";
  }
};

async function once<T>(path: string, init: RequestInit): Promise<T> {
  const response = await fetch(`${BASE}${path}`, { ...init, credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
  const body = (await response.json()) as T | ApiError;
  // 409 and 422 carry a normal command result; everything else that failed carries an error code.
  if (body !== null && typeof body === "object" && "error" in body) throw new StoreError(toStoreCode(body.error.code));
  return body as T;
}

/**
 * Repeats a request once if no usable answer came back. Safe for changes
 * because the repeat is byte for byte the same, including its command ID: if
 * the first one was saved, the server does not apply it again. A refused or
 * outdated command is an answer and is never repeated.
 */
async function request<T>(path: string, body?: unknown): Promise<T> {
  const init: RequestInit = body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
  try {
    return await once<T>(path, init);
  } catch (e) {
    if (e instanceof StoreError && e.code !== "UNAVAILABLE") throw e;
  }
  await new Promise((r) => setTimeout(r, 400));
  try {
    return await once<T>(path, init);
  } catch (e) {
    throw e instanceof StoreError ? e : new StoreError("UNAVAILABLE");
  }
}

export function createServerStore(applicationId: string): ApplicationStore {
  const path = `/${encodeURIComponent(applicationId)}`;
  /** The command whose outcome is not known yet. */
  let uncertain: string | null = null;
  return {
    durable: true,
    load: async () => (await request<ApplicationResponse>(path)).view,
    execute: async (command, expectedRevision) => {
      const commandId = crypto.randomUUID();
      uncertain = commandId;
      try {
        const r = await request<ExecuteResponse>(`${path}/commands`, { commandId, expectedRevision, command });
        uncertain = null;
        return r;
      } catch (e) {
        if (e instanceof StoreError && e.code !== "UNAVAILABLE") uncertain = null;
        throw e;
      }
    },
    reconcile: async () => {
      if (uncertain === null) return { view: (await request<ApplicationResponse>(path)).view, command: { applied: false } };
      const { view, command } = await request<ReconcileResponse>(`${path}?commandId=${uncertain}`);
      uncertain = null;
      return { view, command };
    },
    previewRemoval: async (recordId) => (await request<RemovalPreviewResponse>(`${path}/removal-preview`, { recordId })).impact,
  };
}

export const listApplications = async (): Promise<ApplicationSummary[]> => (await request<ListResponse>("")).applications;
/**
 * The session always comes first: without one, a lost response would leave an
 * application nobody can reach. Reuse the same requestId when the person tries
 * again after a failure, so only one application is created. The lock keeps
 * two tabs that start together from replacing each other's new session.
 */
export async function createApplication(start: "empty" | "example", requestId: string): Promise<string> {
  const work = async () => {
    await request("/session", {});
    return (await request<ApplicationResponse>("", { requestId, start })).applicationId;
  };
  return typeof navigator !== "undefined" && navigator.locks ? navigator.locks.request("application-session", work) : work();
}
/** A single-use permission for one voice session. Use it at once; never store it. */
export const requestVoiceGrant = async (applicationId: string): Promise<string> => (await once<VoiceGrantResponse>(`/${encodeURIComponent(applicationId)}/voice-grant`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).grant;
export const archiveApplication = (applicationId: string): Promise<unknown> => request(`/${encodeURIComponent(applicationId)}/archive`, {});

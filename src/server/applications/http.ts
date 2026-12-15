import { z } from "zod";
import type { ApiErrorCode, ApplicationResponse, ExecuteResponse, ListResponse, RemovalPreviewResponse } from "@/core/application/api-types";
import { CreateRequestSchema, EmptyRequestSchema, ExecuteRequestSchema, RemovalPreviewRequestSchema } from "@/core/application/command-schema";
import { type Actor, type ApplicationRepository, RepositoryError } from "@/core/application/repository";
import { SESSION_COOKIE, SESSION_DAYS, type SessionService } from "./sessions";

/**
 * HTTP layer for saved applications: origin check, session, validation,
 * status codes and sanitized errors. Plain Request in, Response out, so it can
 * be tested without Next.js. Every handler resolves the session itself, and
 * the repository checks access to the application again.
 */
export interface Services {
  repository: ApplicationRepository;
  sessions: SessionService;
}

const MAX_BODY = 64 * 1024;
const STATUS: Record<ApiErrorCode, number> = {
  NO_SESSION: 401, INVALID_REQUEST: 400, CROSS_ORIGIN: 403, TOO_LARGE: 413, NOT_FOUND: 404, UNSUPPORTED_SCHEMA_VERSION: 409, INVALID_STATE: 500,
  DATABASE_NOT_CONFIGURED: 503, DATABASE_NOT_READY: 503, DATABASE_UNAVAILABLE: 503, DATABASE_BUSY: 503, INTERNAL: 500,
};

class HttpError extends Error {
  constructor(public readonly code: ApiErrorCode) {
    super(code);
  }
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });

/** `event` and codes only: no SQL, no URL, no request body, no answers. */
function report(operation: string, e: unknown): Response {
  const code: ApiErrorCode = e instanceof HttpError || e instanceof RepositoryError ? e.code : "INTERNAL";
  const status = STATUS[code];
  if (status >= 500) {
    const cause = (e as { cause?: { code?: unknown } }).cause;
    console.error(JSON.stringify({ event: "application_api_error", operation, code, driverCode: typeof cause?.code === "string" ? cause.code : null }));
  }
  return json({ error: { code } }, status);
}

function cookie(request: Request, name: string): string | undefined {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

/**
 * SameSite=Strict already keeps the cookie off cross-site requests; this also
 * refuses requests from another origin on the same site, such as another port
 * on localhost, and anything that does not say where it comes from.
 */
function requireSameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  const site = request.headers.get("sec-fetch-site");
  let host: string | null = null;
  try {
    host = origin && new URL(origin).host;
  } catch {
    // "null" or malformed: refused below.
  }
  if (!host || host !== request.headers.get("host") || (site !== null && site !== "same-origin")) throw new HttpError("CROSS_ORIGIN");
}

async function body<T>(request: Request, schema: z.ZodType<T>): Promise<T> {
  if (!/^application\/json\b/i.test(request.headers.get("content-type") ?? "")) throw new HttpError("INVALID_REQUEST");
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY) throw new HttpError("TOO_LARGE");
  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (let r = await reader?.read(); r && !r.done; r = await reader!.read()) {
    size += r.value.byteLength;
    if (size > MAX_BODY) {
      await reader!.cancel();
      throw new HttpError("TOO_LARGE");
    }
    chunks.push(r.value);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError("INVALID_REQUEST");
  }
  const r = schema.safeParse(parsed);
  if (!r.success) throw new HttpError("INVALID_REQUEST");
  return r.data;
}

/** An ID that cannot exist is treated like one that does not. */
function applicationId(id: string): string {
  if (!z.uuid().safeParse(id).success) throw new RepositoryError("NOT_FOUND");
  return id.toLowerCase();
}

/** Secure everywhere except plain http on this computer, where Safari would drop a Secure cookie. */
function sessionCookie(request: Request, token: string): string {
  const name = (request.headers.get("host") ?? "").replace(/:\d+$/, "");
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(name);
  return `${SESSION_COOKIE}=${token}; Path=/api/applications; Max-Age=${SESSION_DAYS * 86_400}; HttpOnly; SameSite=Strict${local ? "" : "; Secure"}`;
}

export function createApplicationApi(services: () => Services) {
  const handle = async (operation: string, work: (s: Services) => Promise<Response>): Promise<Response> => {
    try {
      return await work(services());
    } catch (e) {
      return report(operation, e);
    }
  };
  const requireActor = async (s: Services, request: Request): Promise<Actor> => {
    const actor = await s.sessions.verify(cookie(request, SESSION_COOKIE));
    if (!actor) throw new HttpError("NO_SESSION");
    return actor;
  };

  return {
    create: (request: Request) =>
      handle("create", async (s) => {
        requireSameOrigin(request);
        const input = await body(request, CreateRequestSchema);
        const known = await s.sessions.verify(cookie(request, SESSION_COOKIE));
        const issued = known ? null : await s.sessions.issue();
        const created: ApplicationResponse = await s.repository.create(known ?? issued!.actor, input);
        return json(created, 201, issued ? { "set-cookie": sessionCookie(request, issued.token) } : {});
      }),
    /** Without a session there is nothing to list. Listing never creates one. */
    list: (request: Request) =>
      handle("list", async (s) => {
        const actor = await s.sessions.verify(cookie(request, SESSION_COOKIE));
        const response: ListResponse = { applications: actor ? await s.repository.list(actor) : [] };
        return json(response);
      }),
    load: (request: Request, id: string) =>
      handle("load", async (s) => json((await s.repository.load(await requireActor(s, request), applicationId(id))) satisfies ApplicationResponse)),
    execute: (request: Request, id: string) =>
      handle("execute", async (s) => {
        requireSameOrigin(request);
        const actor = await requireActor(s, request);
        const input = await body(request, ExecuteRequestSchema);
        const r: ExecuteResponse = await s.repository.execute(actor, applicationId(id), input);
        return json(r, r.ok ? 200 : ["STALE_REVISION", "COMMAND_ID_REUSED", "ARCHIVED"].includes(r.code) ? 409 : 422);
      }),
    previewRemoval: (request: Request, id: string) =>
      handle("removal_preview", async (s) => {
        requireSameOrigin(request);
        const actor = await requireActor(s, request);
        const { recordId } = await body(request, RemovalPreviewRequestSchema);
        const response: RemovalPreviewResponse = { impact: await s.repository.previewRemoval(actor, applicationId(id), recordId) };
        return json(response);
      }),
    archive: (request: Request, id: string) =>
      handle("archive", async (s) => {
        requireSameOrigin(request);
        const actor = await requireActor(s, request);
        await body(request, EmptyRequestSchema);
        await s.repository.archive(actor, applicationId(id));
        return json({ archived: true });
      }),
  };
}
export { HttpError };

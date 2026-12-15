import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { BrowserActor } from "../../core/application/repository";
import type { Pool } from "../db/pool";
import { guarded } from "./postgres-repository";

/**
 * Demo sessions. NOT a production identity solution: whoever holds the cookie
 * is the user, there is no login, and losing the cookie loses access.
 */
export const SESSION_COOKIE = "navigator_session";
export const SESSION_DAYS = 30;

const hash = (token: string) => createHash("sha256").update(token).digest();

export interface SessionService {
  /** The actor for a cookie value this server issued, or null. */
  verify(token: string | undefined): Promise<BrowserActor | null>;
  /** A new session. `token` goes into the cookie and is never stored or logged. */
  issue(): Promise<{ actor: BrowserActor; token: string }>;
}

export function createSessionService(pool: Pool): SessionService {
  return {
    verify: async (token) => {
      if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
      const r = await guarded(() => pool.query<{ id: string }>("SELECT id FROM demo_sessions WHERE token_hash = $1 AND expires_at > now()", [hash(token)]));
      return r.rows[0] ? { sessionId: r.rows[0].id } : null;
    },
    issue: async () => {
      const token = randomBytes(32).toString("base64url");
      const id = randomUUID();
      await guarded(() => pool.query("INSERT INTO demo_sessions (id, token_hash, expires_at) VALUES ($1, $2, now() + make_interval(days => $3))", [id, hash(token), SESSION_DAYS]));
      return { actor: { sessionId: id }, token };
    },
  };
}

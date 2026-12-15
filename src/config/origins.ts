import { EnvValidationError } from "./env";

/**
 * Web addresses this application is served from. Requests that change data
 * must come from exactly one of them: scheme, host and port. Set
 * APP_ORIGINS (comma-separated) when it is not http://localhost:3000.
 */
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function loadTrustedOrigins(source: Record<string, string | undefined> = process.env): string[] {
  const origins = (source.APP_ORIGINS || "http://localhost:3000").split(",").map((x) => x.trim());
  for (const o of origins) {
    let u: URL | null = null;
    try {
      u = new URL(o);
    } catch {
      // Reported below.
    }
    if (!u || u.origin !== o || o.includes("*") || !["http:", "https:"].includes(u.protocol)) throw new EnvValidationError(["APP_ORIGINS: each entry must be an exact origin such as https://demo.example, without a path, trailing slash or wildcard"]);
    if (u.protocol === "http:" && !LOOPBACK.has(u.hostname)) throw new EnvValidationError(["APP_ORIGINS: http is only allowed for this computer; use https elsewhere"]);
  }
  return origins;
}

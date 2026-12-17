// Loaded before everything else in every free test command, and by every Vitest file. Two things, so that no free test can cost money:
// 1. Provider keys are empty, also if .env or the shell has them. Empty instead of deleted: a later reader of .env does not replace an empty one.
// 2. Connections are allowed to this computer only. This is a list of what is allowed, so a provider nobody thought of is refused too.
// A refused attempt is also written down. The runner fails because of it even if the code under test caught the error.
import { appendFileSync } from "node:fs";
import net from "node:net";

export const isKey = (name) => /_API_KEY$/.test(name);
export function emptyKeys(env) {
  for (const name of Object.keys(env)) if (isKey(name)) env[name] = "";
  env.OPENAI_API_KEY = "";
  return env;
}
export const isLocal = (host) => /^(localhost|127(\.\d{1,3}){3}|\[?::1\]?|\[?::ffff:127(\.\d{1,3}){3}\]?|0\.0\.0\.0)$/i.test(host);
export function refused(host) {
  if (process.env.PAID_GUARD_LOG) appendFileSync(process.env.PAID_GUARD_LOG, `${host}\n`);
  return new Error(`Free tests may only connect to this computer, not to ${host}. Use a mock. Live tests: npm run test:paid:plan (AGENTS.md).`);
}

emptyKeys(process.env);
const MARK = Symbol.for("medicaid-voice-navigator.no-paid-providers");
if (!globalThis[MARK]) {
  globalThis[MARK] = true;
  const connect = net.Socket.prototype.connect;
  // fetch, http, https, tls, http2 and ws all end here.
  net.Socket.prototype.connect = function (...args) {
    const first = Array.isArray(args[0]) ? args[0][0] : args[0];
    const o = first !== null && typeof first === "object" ? first : { port: first, host: typeof args[1] === "string" ? args[1] : undefined };
    // Only a real path is a local socket file: https passes `path: null` together with a host.
    const socketFile = Boolean(o.path) || (typeof first === "string" && Number.isNaN(Number(first)));
    const host = String(o.host ?? "localhost");
    if (!socketFile && !isLocal(host)) {
      // Like a connection that failed, so that every client reports it in its usual way.
      const error = refused(host);
      process.nextTick(() => this.destroy(error));
      return this;
    }
    return connect.apply(this, args);
  };
}

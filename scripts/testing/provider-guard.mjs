// The parts of the free-test guard. Importing this file changes nothing: only `activateGuard` does, and only no-paid-providers.mjs calls it.
// Live tests share some of these modules. If an import switched the guard on, an approved live test would lose its key and its network.
import { appendFileSync } from "node:fs";
import net from "node:net";

export const isKey = (name) => /_API_KEY$/.test(name);
/** Empty instead of deleted: a later reader of .env does not replace an empty value. Changes and returns `env`. */
export function emptyKeys(env) {
  for (const name of Object.keys(env)) if (isKey(name)) env[name] = "";
  env.OPENAI_API_KEY = "";
  return env;
}
export const isLocal = (host) => /^(localhost|127(\.\d{1,3}){3}|\[?::1\]?|\[?::ffff:127(\.\d{1,3}){3}\]?|0\.0\.0\.0)$/i.test(host);
/** Writes the attempt down, so that the runner fails even if the code under test catches the error. */
export function refused(host) {
  if (process.env.PAID_GUARD_LOG) appendFileSync(process.env.PAID_GUARD_LOG, `${host}\n`);
  return new Error(`Free tests may only connect to this computer, not to ${host}. Use a mock. Live tests: npm run test:paid:plan (AGENTS.md).`);
}

const MARK = Symbol.for("medicaid-voice-navigator.no-paid-providers");
export const guardActive = () => globalThis[MARK] === true;
/** Whether the commands of `env` run behind the guard. */
export const guardedEnv = (env) => Boolean(env.PAID_GUARD_LOG) || (env.NODE_OPTIONS ?? "").includes("no-paid-providers");

/** From now on this process has no provider keys and can connect to this computer only. Cannot be undone. */
export function activateGuard() {
  emptyKeys(process.env);
  if (guardActive()) return;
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

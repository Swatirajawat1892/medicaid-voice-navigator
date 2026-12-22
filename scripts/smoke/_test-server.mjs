// Starts the production web server on the TEST database, never on the development one.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { loadTestDatabaseTarget } from "../../src/config/database.ts";
import { migrate } from "../../src/server/db/migrate.ts";
import { createPool } from "../../src/server/db/pool.ts";
import { isLocal, refused } from "../testing/provider-guard.mjs";

/** For Chrome: no other computer can be found. */
export const LOCAL_ONLY = ["--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1"];
/** Every request of a page to another computer is reported, so the run fails (scripts/testing). */
export function localOnly(browser) {
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (o) => {
    const context = await newContext(o);
    context.on("request", (r) => { const { protocol, hostname } = new URL(r.url()); if (/^(http|ws)s?:$/.test(protocol) && !isLocal(hostname)) refused(hostname); });
    return context;
  };
  return browser;
}

/** Another checkout that runs its walkthroughs at the same time needs another port. */
export const WALKTHROUGH_PORT = Number(process.env.WALKTHROUGH_PORT ?? 3056);

export async function startTestServer(port) {
  if (!existsSync(".next/BUILD_ID")) throw new Error("No production build. Run: npm run build:web");
  const target = loadTestDatabaseTarget();
  const pool = createPool(target, { max: 1 });
  try {
    await migrate(pool);
  } catch (e) {
    throw new Error(`The test database is not usable (${e.code ?? e.message}). Start it with: npm run db:test:up`);
  } finally {
    await pool.end();
  }
  const url = `http://localhost:${port}`;
  const log = [];
  let child;
  const start = async () => {
    child = spawn(process.execPath, [path.join("node_modules", "next", "dist", "bin", "next"), "start", "--port", String(port), "--hostname", "localhost"], {
      env: { ...process.env, DATABASE_URL: target.url, TEST_DATABASE_URL: "", APP_ORIGINS: url, NODE_ENV: "production" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const mine = child;
    for (const s of [mine.stdout, mine.stderr]) s.on("data", (d) => log.push(String(d)));
    for (let i = 0; i < 100; i++) {
      if (mine.exitCode !== null) throw new Error(`The web server stopped: ${log.join("").slice(-400)}`);
      if (await fetch(`${url}/application`).then((r) => r.ok, () => false)) return;
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error("The web server did not start");
  };
  const stop = () => new Promise((done) => {
    if (child.exitCode !== null || child.signalCode !== null) return done();
    child.once("exit", done);
    child.kill();
  });
  await start();
  process.on("exit", () => child.kill());
  return { url, start, stop, log, pid: () => child.pid };
}

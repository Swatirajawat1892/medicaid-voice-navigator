// Runs the free tests: npm test, test:unit, test:integration, test:e2e, test:all. Nothing here can reach a paid provider.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { emptyKeys } from "./provider-guard.mjs";

const GUARD = new URL("./no-paid-providers.mjs", import.meta.url).href;
const node = (...args) => [process.execPath, ...args];
const walkthroughs = ["application-walkthrough", "persistence-walkthrough", "ui-walkthrough"].map((f) => node("--import", "tsx", `scripts/smoke/${f}.mjs`));
/** Name -> commands, in order. `env`: needs the addresses of the test database from .env. */
export const SUITES = {
  unit: { steps: (more) => [node("scripts/run-vitest.mjs", "run", ...more)] },
  integration: { env: true, steps: (more) => [node("scripts/run-vitest.mjs", "run", "--config", "vitest.integration.config.ts", ...more)] },
  e2e: { env: true, steps: () => [node("node_modules/next/dist/bin/next", "build"), ...walkthroughs] },
  /** Like e2e, with the build that is already there. */
  walkthrough: { env: true, steps: () => walkthroughs },
};

/** Runs commands behind the guard. False if one failed or tried to leave this computer, even if it ended well. */
export function runGuarded(steps, env = process.env) {
  const log = path.join(mkdtempSync(path.join(tmpdir(), "free-tests-")), "refused.txt");
  const guarded = emptyKeys({ ...env, PAID_GUARD_LOG: log, NODE_OPTIONS: `${env.NODE_OPTIONS ?? ""} --import=${GUARD}`.trim(), NEXT_TELEMETRY_DISABLED: "1", MASTRA_TELEMETRY_DISABLED: "1" });
  const ok = steps.every(([command, ...args]) => spawnSync(command, args, { stdio: "inherit", env: guarded }).status === 0);
  if (!existsSync(log)) return ok;
  console.error(`FAILED: free tests tried to connect to ${[...new Set(readFileSync(log, "utf8").trim().split("\n"))].join(", ")}. The connection was refused.`);
  return false;
}

function main() {
  const [name, ...more] = process.argv.slice(2);
  const names = name === "all" ? ["unit", "integration", "e2e"] : [name];
  if (names.some((n) => !Object.hasOwn(SUITES, n)) || (name === "all" && more.length > 0)) { console.error(`Usage: free.mjs ${Object.keys(SUITES).join("|")}|all`); process.exit(2); }
  if (more.some((a) => a === "--paid" || a.startsWith("--max-usd"))) { console.error("These are the free tests. Live tests: npm run test:paid:plan"); process.exit(2); }
  if (names.some((n) => SUITES[n].env) && existsSync(".env")) process.loadEnvFile(".env");
  const results = names.map((n) => [n, runGuarded(SUITES[n].steps(more))]);
  console.log(`\nFree tests: ${results.map(([n, ok]) => `${n} ${ok ? "passed" : "FAILED"}`).join(", ")}\nPaid tests: skipped (never part of this command)\nEstimated API spend: $0\nThe provider is mocked or not used: these results say nothing about its real behaviour.`);
  process.exit(results.every(([, ok]) => ok) ? 0 : 1);
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();

// The way to the live tests. `plan` shows scenarios and estimated costs and cannot start anything.
// `run` starts exactly one script, and only with --paid --max-usd=N, after the owner approved that run (AGENTS.md).
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { runGuarded } from "./free.mjs";

export const PAID_SCRIPTS = {
  "voice-application": "scripts/smoke/application-voice-eval.mjs",
  "voice-telemetry": "scripts/observability/voice-eval.mjs",
  "voice-first-name": "scripts/smoke/voice-smoke.mjs",
  "name-cases": "scripts/smoke/name-eval.mjs",
  "caller-clips": "scripts/smoke/generate-clips.mjs",
  "input-robustness": "scripts/eval/input-robustness-eval.mjs",
  "name-transcription": "scripts/eval/name-transcription-probe.mjs",
  transcription: "scripts/eval/transcription-eval.mjs",
};
/** What is wrong with a request to run live tests, or null. */
export function problem(name, args) {
  if (!name || !Object.hasOwn(PAID_SCRIPTS, name)) return `Name one live test: ${Object.keys(PAID_SCRIPTS).join(", ")}.`;
  const usd = Number(args.find((a) => a.startsWith("--max-usd="))?.slice(10));
  if (!args.includes("--paid") || !(usd > 0)) return "Live tests need both --paid and --max-usd=N, with the amount the owner approved for this run.";
  return null;
}

function plan(name, args) {
  if (args.includes("--paid")) { console.error("The plan starts nothing. Leave out --paid."); return 2; }
  const chosen = name ? { [name]: PAID_SCRIPTS[name] } : PAID_SCRIPTS;
  if (Object.values(chosen).some((f) => !f)) { console.error(problem(name, args)); return 2; }
  for (const [n, file] of Object.entries(chosen)) {
    console.log(`\n== ${n}: npm run test:paid -- ${n} [options of the script]`);
    // Behind the guard, without a key. Each script shows its costs and stops with 2.
    const ok = runGuarded([[process.execPath, "-e", `process.exit(require("node:child_process").spawnSync(process.execPath, ${JSON.stringify(["--import", "tsx", file, ...args])}, { stdio: "inherit" }).status === 2 ? 0 : 1)`]]);
    if (!ok) { console.error(`${file} did not stop as it must.`); return 1; }
  }
  console.log("\nNothing was started. Estimated API spend: $0. Every run needs the owner's approval of that run and its amount.");
  return 0;
}
function run(name, args) {
  const wrong = problem(name, args);
  if (wrong) { console.error(`${wrong}\nNothing was started. Costs: npm run test:paid:plan`); return 2; }
  if (existsSync(".env")) process.loadEnvFile(".env");
  return spawnSync(process.execPath, ["--import", "tsx", PAID_SCRIPTS[name], ...args], { stdio: "inherit" }).status ?? 1;
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [what, ...rest] = process.argv.slice(2), name = rest[0]?.startsWith("--") ? undefined : rest.shift();
  process.exit(what === "plan" ? plan(name, rest) : what === "run" ? run(name, rest) : 2);
}

// Full rehearsals of the live benchmark with a stand-in for OpenAI: once as it should be, and once with each fault, which must FAIL.
// Free, behind the guard of the free tests. Needs: npm run build:web, npm run db:test:up. Usage: npm run benchmark:rehearse [-- --only=x] [-- --good]
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { FAULTS, MISTAKE } from "./fake-realtime.mjs";
import { guardedEnv } from "./provider-guard.mjs";
import { runGuarded } from "./free.mjs";

const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7) ?? "correction", config = process.argv.find((a) => a.startsWith("--config="))?.slice(9) ?? "mini-minimal";
/** What the output has to name, so that a run that fails for another reason is not taken for a noticed fault. */
const SIGNS = {
  effort: "configuration not verified: effort", model: "configuration not verified: model", hangup: "the end of the call was not confirmed", usage: "usage not reconciled: output", error: "provider error server_error",
  reference: "provider error item_not_found", failed: "a reply failed", traces: "usage not reconciled: not compared", mute: "not completed: timed out",
};
if (!guardedEnv(process.env)) {
  if (existsSync(".env")) process.loadEnvFile(".env");
  process.exit(runGuarded([[process.execPath, ...process.argv.slice(1)]]) ? 0 : 1);
}
let bad = 0;
for (const fault of [null, ...(process.argv.includes("--good") ? [] : [MISTAKE, ...FAULTS])]) {
  const r = spawnSync(process.execPath, ["--import", "tsx", "scripts/smoke/bounded-context-check.mjs", `--config=${config}`, `--only=${only}`, "--rehearse", "--fake-provider", ...(fault ? [`--fault=${fault}`] : [])], { encoding: "utf8", timeout: 240_000 });
  const line = r.stdout.split("\n").filter((l) => l.startsWith("BENCHMARK")).join("\n"), kept = /end was NOT confirmed/.test(r.stdout);
  const ok = fault === MISTAKE ? r.status === 2 && /passes the acceptance criteria/.test(line) && !kept && /2 of 2 answers right, 1 at the first attempt \(0 requests repeated, 1 questions answered\)/.test(r.stdout) : fault === null ? r.status === 2 && /passes the acceptance criteria/.test(line) && !/FAILS/.test(line) && !kept : r.status === 1 && line.includes(`FAILS`) && line.includes(SIGNS[fault]) && kept === (fault === "hangup");
  if (!ok) { bad++; console.log(`${r.stdout.slice(-3000)}\n${r.stderr.slice(-1500)}`); }
  console.log(`${ok ? "PASS" : "FAIL"} ${fault === null ? "without a fault: passes, and gives the reservation back" : fault === MISTAKE ? "a malformed tool call, as in the failed live call: the conversation recovers, and the answer is not counted as a first attempt" : `fault "${fault}": noticed, not recorded as a pass${fault === "hangup" ? ", and the reservation stays" : ""}`}`);
}
console.log(`\nStand-in for OpenAI, $0. This says nothing about the real provider.`);
process.exit(bad ? 1 : 0);

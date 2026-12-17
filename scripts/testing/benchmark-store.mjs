// Where records of live benchmark calls are kept: .smoke/benchmark/<configuration>/, ignored by Git. One file per call, never overwritten.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const git = (...a) => execFileSync("git", a, { encoding: "utf8" }).trim();
/** Everything that decides how the assistant behaves and how it is judged. Documents and other scripts may change in between. */
const PARTS = ["src", "forms", "scripts/testing", "scripts/smoke/bounded-context-check.mjs", "package-lock.json"];
export function codeVersion() {
  return { code: createHash("sha256").update(PARTS.map((p) => git("rev-parse", `HEAD:${p}`)).join()).digest("hex").slice(0, 12), codeDirty: git("status", "--porcelain", "--", ...PARTS) !== "" };
}
export function saveRun(run, root = ".smoke/benchmark") {
  const dir = path.join(root, run.configName.replace(":", "-"));
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${run.scenario}-${run.at.replace(/[:.]/g, "-")}.json`);
  writeFileSync(file, JSON.stringify(run, null, 1), { flag: "wx" });
  return file;
}
/** A file that cannot be read is an error: leaving out a run would change the result. */
export function loadRuns(root = ".smoke/benchmark") {
  let files;
  try { files = readdirSync(root, { recursive: true, encoding: "utf8" }); } catch { return []; }
  return files.filter((f) => f.endsWith(".json")).sort().map((f) => JSON.parse(readFileSync(path.join(root, f), "utf8")));
}

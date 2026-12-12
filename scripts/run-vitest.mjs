// Launches Vitest with a normalized working directory.
// Windows: a lowercase drive letter in the cwd (c:\...) makes Vitest 5.1.2
// load its own module twice, and every suite fails at collection with
// "Cannot read properties of undefined (reading 'config')". Reproduced
// deterministically (docs/PROGRESS.md, TASK-002). The fix must run before
// Vitest starts, so it cannot live in vitest.config.ts.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
// Every path Vitest sees must use the same drive-letter case: cwd, its own
// entry point, and the cwd hints npm passes through the environment.
const normalize = (p) => (process.platform === "win32" && /^[a-z]:/.test(p) ? p.charAt(0).toUpperCase() + p.slice(1) : p);
const cwd = normalize(process.cwd());
const vitestBin = normalize(path.join(path.dirname(require.resolve("vitest/package.json")), "vitest.mjs"));
const env = { ...process.env };
for (const key of ["PWD", "INIT_CWD"]) if (env[key]) env[key] = normalize(env[key]);
const result = spawnSync(process.execPath, [vitestBin, ...process.argv.slice(2)], { cwd, env, stdio: "inherit" });
process.exit(result.status ?? 1);

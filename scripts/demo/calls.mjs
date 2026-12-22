// Your calls with the demo, one line each, apart from automated tests: latency, errors, tokens and estimated cost (docs/DEMO.md).
// Usage: npm run demo:calls [-- --voice=4120 --hours=24]   Only reads from the running voice server.
import { spawnSync } from "node:child_process";
const voice = process.argv.find((a) => a.startsWith("--voice="))?.split("=")[1] ?? "4120", hours = process.argv.find((a) => a.startsWith("--hours="))?.split("=")[1] ?? "24";
process.exit(spawnSync(process.execPath, ["--import", "tsx", "scripts/observability/report.ts", "--calls", `--hours=${hours}`], { stdio: "inherit", env: { ...process.env, MASTRA_BASE_URL: `http://localhost:${voice}` } }).status ?? 1);

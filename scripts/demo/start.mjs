// Starts the demo: web page and voice server, in one of two configurations, next to anything else that runs (docs/DEMO.md).
// Usage: npm run demo:baseline | npm run demo:optimized   [-- --web=3010 --voice=4120]
// Calls made with it are REAL and cost money: they are yours, made by hand. Nothing here calls the provider by itself.
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

const PROFILES = {
  baseline: { title: "Baseline: gpt-realtime-2.1, full context", env: { OPENAI_REALTIME_MODEL: "gpt-realtime-2.1", VOICE_CONTEXT: "full" } },
  optimized: { title: "Cost-optimized: gpt-realtime-2.1-mini, minimal reasoning, bounded context", env: { OPENAI_REALTIME_MODEL: "gpt-realtime-2.1-mini", OPENAI_REALTIME_REASONING: "minimal", VOICE_CONTEXT: "bounded" } },
};
/**
 * The same in both configurations, so that they differ only in model, reasoning and context:
 * a clear yes or no to an ordinary yes/no question is saved without a read-back, and each call
 * gets a local transcript in data/local/demo-transcripts (never committed or sent anywhere).
 */
const DEMO = { VOICE_YES_NO: "answer", VOICE_TRANSCRIPTS_DIR: path.resolve("data/local/demo-transcripts") };
const name = process.argv[2], profile = PROFILES[name];
const arg = (k, d) => Number(process.argv.find((a) => a.startsWith(`--${k}=`))?.split("=")[1] ?? d);
if (!profile) { console.error(`Usage: node scripts/demo/start.mjs ${Object.keys(PROFILES).join("|")} [--web=3010 --voice=4120]`); process.exit(2); }
if (!existsSync(".env")) { console.error("No .env here. Copy .env.example to .env and set OPENAI_API_KEY and POSTGRES_* (docs/DEMO.md)."); process.exit(2); }
process.loadEnvFile(".env");
for (const k of ["OPENAI_REALTIME_MODEL", "OPENAI_REALTIME_REASONING", "VOICE_CONTEXT", ...Object.keys(DEMO)]) if (process.env[k] !== undefined && !(k in profile.env)) { console.error(`.env sets ${k}; remove it, the configuration decides it.`); process.exit(2); }
if (!process.env.OPENAI_API_KEY) { console.error("OPENAI_API_KEY is not set in .env: voice will not work."); process.exit(2); }

const web = arg("web", 3010), voice = arg("voice", 4120), { POSTGRES_USER: user, POSTGRES_PASSWORD: password } = process.env;
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("OPENAI_REALTIME_") && k !== "VOICE_CONTEXT")),
  ...profile.env, ...DEMO, APP_MODE: "synthetic", EMR_ADAPTER: "mock", APP_ORIGINS: `http://localhost:${web}`, MASTRA_BASE_URL: `http://localhost:${voice}`,
  // Its own database (compose.demo.yaml): nothing of another checkout is touched.
  DATABASE_URL: `postgresql://${encodeURIComponent(user ?? "")}:${encodeURIComponent(password ?? "")}@localhost:5453/navigator_demo`,
  POSTGRES_DB: "navigator_demo", NEXT_TELEMETRY_DISABLED: "1", MASTRA_TELEMETRY_DISABLED: "1",
};
const run = (args, o = {}) => spawnSync(process.execPath, args, { stdio: "inherit", env, ...o });
console.log(`\n${profile.title}\n`);
if (spawnSync("docker", ["compose", "--file", "compose.demo.yaml", "up", "--detach", "--wait", "db"], { stdio: "inherit", env }).status !== 0) process.exit(1);
if (run(["--import", "tsx", "scripts/db/migrate.ts"]).status !== 0) process.exit(1);
const children = [
  spawn(process.execPath, ["node_modules/mastra/dist/index.js", "dev"], { stdio: "inherit", env }),
  spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", "--port", String(web), "--hostname", "localhost"], { stdio: "inherit", env }),
];
console.log(`\n  Open http://localhost:${web}/application   (voice server http://localhost:${voice}, Studio http://localhost:${voice})\n  Your calls afterwards: npm run demo:calls -- --voice=${voice}\n  Transcripts of your calls: ${DEMO.VOICE_TRANSCRIPTS_DIR}/\n  Stop with Ctrl+C.\n`);
const stop = () => { for (const c of children) c.kill("SIGTERM"); process.exit(0); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
for (const c of children) c.on("exit", (code) => { if (code) { console.error(`A server stopped (${code}).`); stop(); } });

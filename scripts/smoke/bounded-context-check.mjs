// PAID. Does OpenAI accept what bounded context sends, and are the right answers saved? One short call for each scenario.
// REAL: Chrome, WebRTC, OpenAI Realtime and transcription, Mastra, PostgreSQL (test database). SYNTHETIC: the caller (TTS) and the application.
// Not a human microphone test. VOICE_CONTEXT=bounded is set for the server this script starts, and nowhere else.
// Needs: npm run build:web, npm run db:test:up, the port of MASTRA_BASE_URL free.
// Usage: npm run test:paid:plan -- bounded-context                       costs of all scenarios, starts nothing
//        npm run test:paid:plan -- bounded-context --rehearse [--only=x] FREE: everything except the call, without a key
//        npm run test:paid -- bounded-context --only=references --paid --max-usd=N     after the owner approved exactly this
//        --config=mini-minimal: one configuration of the model benchmark instead (scripts/testing/benchmark.mjs). Repeatable only by hand.
// Ends the call at once after a provider error, a failed reply, a fallback to the whole conversation, a wrong save or the time limit. Repeats nothing.
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import OpenAI from "openai";
import { chromium } from "playwright-core";
import { loadTestDatabaseTarget } from "../../src/config/database.ts";
import { openPaidRun } from "../../src/cost/budget.ts";
import { createPool } from "../../src/server/db/pool.ts";
import { CONFIGS, notVerified, settingsFor } from "../testing/benchmark.mjs";
import { callEnded, createCall, outcome } from "../testing/live-call.mjs";
import { createJudge, mustStop, notShown, reconcileUsage, SCENARIOS, usageNumbers } from "../testing/live-scenarios.mjs";
import { LOCAL_ONLY, localOnly, startTestServer } from "./_test-server.mjs";

const arg = (n, d) => (process.argv.find((a) => a.startsWith(`--${n}=`)) ?? `--${n}=${d}`).split("=").slice(1).join("=");
/** All of them in a plan. A live run has to name what was approved. */
const ONLY = arg("only", process.argv.includes("--paid") ? "references" : Object.keys(SCENARIOS).join()).split(",");
if (ONLY.some((n) => !Object.hasOwn(SCENARIOS, n))) { console.error(`Unknown scenario. Known: ${Object.keys(SCENARIOS).join(", ")}`); process.exit(1); }
/** Without a name: the application's model as it is, with bounded context. */
const CONFIG = arg("config", ""), config = CONFIG ? CONFIGS[CONFIG] : { ...CONFIGS.today, context: "bounded" };
if (!config) { console.error(`Unknown configuration. Known: ${Object.keys(CONFIGS).join(", ")}`); process.exit(1); }
const REHEARSE = process.argv.includes("--rehearse") && !process.argv.includes("--paid");
const paid = REHEARSE ? null : openPaidRun({ script: "bounded-context-check", scenarios: ONLY.map((id) => ({ id, title: `${CONFIG ? `[${CONFIG}: ${config.model}, effort ${config.effort ?? "default"}, ${config.context} context, ${config.input}] ` : ""}${SCENARIOS[id].title}`, calls: 1, minutes: SCENARIOS[id].minutes })) });

const MASTRA = process.env.MASTRA_BASE_URL ?? "http://localhost:4111", CHROME = process.env.CHROME ?? (process.platform === "win32" ? "C:/Program Files/Google/Chrome/Application/chrome.exe" : "/usr/bin/google-chrome");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (scenario, what, ok, detail = "") => { results.push({ scenario, what, ok: Boolean(ok), detail }); console.log(`${ok ? "PASS" : "FAIL"} [${scenario}] ${what}${detail ? ` (${detail})` : ""}`); };

// ---------- speech of the caller: reused, and made before any call starts ----------
const file = (text) => `.smoke/clips/application/${createHash("sha256").update(text).digest("hex").slice(0, 16)}.wav`;
const clips = new Map();
await mkdir(".smoke/clips/application", { recursive: true });
for (const text of new Set(ONLY.flatMap((n) => SCENARIOS[n].steps.map((s) => s.say)))) {
  const old = await readFile(file(text)).catch(() => null);
  if (old) { clips.set(text, old.toString("base64")); continue; }
  if (REHEARSE) { console.log(`   not recorded yet, would be paid for: "${text}"`); continue; }
  paid.tts(text);
  const r = await new OpenAI({ maxRetries: 0 }).audio.speech.create({ model: "gpt-4o-mini-tts", voice: "coral", input: text, response_format: "wav", instructions: "Speak clearly, at a normal conversational pace." });
  const buf = Buffer.from(await r.arrayBuffer());
  await writeFile(file(text), buf);
  clips.set(text, buf.toString("base64"));
}

// ---------- servers of its own ----------
if (await fetch(`${MASTRA}/api/tools`).then(() => true, () => false)) throw new Error(`Another voice server uses ${MASTRA}. Stop it, or use a worktree with its own ports.`);
const web = await startTestServer(3056), log = [];
const server = spawn(process.execPath, [path.join("node_modules", "mastra", "dist", "index.js"), "dev"], { env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== "OPENAI_REALTIME_REASONING")), ...settingsFor(config), ...(REHEARSE ? { MASTRA_OFFLINE: "true", MASTRA_AUTO_REFRESH_PROVIDERS: "false" } : {}), APP_ORIGINS: web.url, DATABASE_URL: loadTestDatabaseTarget().url, MASTRA_TELEMETRY_DISABLED: "1" }, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
for (const s of [server.stdout, server.stderr]) s.on("data", (d) => log.push(String(d)));
const stopServer = () => { try { if (process.platform === "win32") server.kill(); else process.kill(-server.pid, "SIGTERM"); } catch { /* already gone */ } };
process.on("exit", stopServer);
for (let i = 0; !(await fetch(`${MASTRA}/api/tools`).then((r) => r.ok, () => false)); i++) {
  if (i > 120) throw new Error(`The voice server did not start: ${log.join("").slice(-400)}`);
  await sleep(500);
}

const started = await chromium.launch({ executablePath: CHROME, headless: true, args: ["--autoplay-policy=no-user-gesture-required", "--use-fake-ui-for-media-stream", ...(REHEARSE ? LOCAL_ONLY : [])] });
const browser = REHEARSE ? localOnly(started) : started;

/** What happened to the application, revision by revision. Field names and record IDs, no values. */
const pool = createPool(loadTestDatabaseTarget(), { max: 1 });
const history = async (id) => (await pool.query("SELECT event_type, affected_field_id, affected_record_id, resulting_revision FROM application_events WHERE application_id = $1 ORDER BY id", [id])).rows.map((x) => ({ type: x.event_type, fieldId: x.affected_field_id, recordId: x.affected_record_id, revision: x.resulting_revision }));

/** Returns null if it could not be prepared or, in a rehearsal, "ready". */
async function run(name) {
  const scenario = SCENARIOS[name], context = await browser.newContext({ permissions: ["microphone"], viewport: { width: 1180, height: 1000 } }), seen = new Map();
  await context.addInitScript(() => {
    const ac = new AudioContext({ sampleRate: 48000 }), dest = ac.createMediaStreamDestination(), floor = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate), ch = floor.getChannelData(0);
    for (let i = 0; i < ch.length; i++) ch[i] = (Math.random() * 2 - 1) * 0.002;
    const loop = ac.createBufferSource();
    Object.assign(loop, { buffer: floor, loop: true });
    loop.connect(dest);
    loop.start();
    window.__say = async (b64) => { await ac.resume(); const s = ac.createBufferSource(); s.buffer = await ac.decodeAudioData(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer); s.connect(dest); s.start(); };
    navigator.mediaDevices.getUserMedia = async () => { await ac.resume(); return dest.stream; };
    // What the provider itself reports, next to what our server recorded. Only the usage object is kept, never the event.
    window.__usage = [];
    const create = RTCPeerConnection.prototype.createDataChannel;
    RTCPeerConnection.prototype.createDataChannel = function (...a) {
      const channel = create.apply(this, a);
      channel.addEventListener("message", (m) => { try { const e = JSON.parse(m.data); if (e.type === "response.done") window.__usage.push({ id: e.response?.id, usage: e.response?.usage ?? null }); } catch { /* not ours */ } });
      return channel;
    };
  });
  const page = await context.newPage();
  let snap = null, reserved = null, from = 0;
  const call = createCall({
    minutes: scenario.minutes,
    hangUp: () => page.getByRole("button", { name: "End voice" }).click({ timeout: 4000 }),
    isOver: async () => { for (const t = Date.now() + 12_000; Date.now() < t && !callEnded(snap); await sleep(100)); return callEnded(snap); },
    settle: (over) => paid.settle(reserved, over),
    onStop: (why) => console.log(`STOP [${name}] ${why}`),
  });
  page.on("response", async (r) => {
    if (!r.url().endsWith("/state") || !r.ok()) return;
    snap = await r.json().catch(() => snap);
    for (const e of snap?.timeline ?? []) { if (seen.has(e.seq)) continue; seen.set(e.seq, e); const why = mustStop(e); if (why) call.halt(why); }
  });
  const timeline = () => [...seen.values()].sort((a, b) => a.seq - b.seq), last = () => timeline().at(-1)?.seq ?? 0;
  const until = async (f, ms, what) => { for (const t = Date.now() + ms; Date.now() < t; await sleep(60)) { if (call.stopped) throw new Error(call.stopped); if (await f()) return; } throw new Error(`timed out: ${what}`); };
  const settled = async (after = 0) => {
    await until(() => {
      const t = timeline().filter((e) => e.seq > after), of = (...k) => t.filter((e) => k.includes(e.kind)).at(-1);
      const s = of("model_audio_started"), q = of("response_requested", "response_created", "tool_executed"), f = of("model_audio_delivered", "model_audio_interrupted");
      return s && f && f.seq > s.seq && (!q || q.seq < f.seq);
    }, 30_000, "the assistant to finish");
    await sleep(300);
  };
  let usage = [], session = null, seconds = 0, over = true, ready = false;
  try {
    await page.goto(`${web.url}/application`);
    await page.getByRole("button", { name: scenario.start === "example" ? "Start with the example family" : "Start a new application" }).click();
    await page.locator(".save.saved").waitFor();
    const id = new URL(page.url()).searchParams.get("id");
    const api = (p, body) => page.evaluate(async ([url, b]) => { const r = await fetch(url, b === null ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }); return r.json(); }, [`/api/applications/${id}${p}`, body ?? null]);
    const view = async () => (await api("")).view;
    const command = async (c) => { const r = await api("/commands", { commandId: randomUUID(), expectedRevision: (await view()).revision, command: c }); if (!r.ok) throw new Error(`${c.type}: ${r.code}`); return r; };
    await scenario.setup({ view, command });
    const before = await view(), judge = createJudge(scenario, before);
    await page.reload();
    await page.locator(".save.saved").waitFor();
    if (REHEARSE) {
      await page.getByRole("button", { name: "Start voice" }).waitFor({ timeout: 10_000 });
      console.log(`READY [${name}] the application is prepared and voice could start; open: ${before.steps.map((s) => ("key" in s ? s.key.replace(/^.*\//, "") : s.groupId)).join(", ")}`);
      const events = await history(id);
      if (Math.max(...events.map((e) => e.revision)) !== before.revision || judge.step({ say: "" }, before, events).length) throw new Error("the history of the application could not be judged");
      ready = true;
      return "ready";
    }
    reserved = paid.begin(scenario.minutes); // Throws if a limit is reached: then no call starts.
    from = Date.now();
    call.start();
    await page.getByRole("button", { name: "Start voice" }).click();
    await until(() => snap?.session?.sidebandStatus === "open", 20_000, "the voice connection");
    session = snap.session.sessionId;
    await settled();
    for (const step of scenario.steps) {
      const mark = last();
      await page.evaluate((b) => window.__say(b), clips.get(step.say));
      await until(() => timeline().some((e) => e.seq > mark && e.kind === "turn_decided"), 15_000, `the turn "${step.say}"`);
      await settled(mark);
      const after = await view(), wrong = judge.step(step, after, await history(id));
      check(name, `"${step.say}": exactly the right answers are saved`, wrong.length === 0, wrong.join("; "));
      if (wrong.length) call.halt(`wrong save: ${wrong.join("; ")}`);
    }
  } catch (e) {
    check(name, REHEARSE ? "everything up to the call works" : "the call was completed", false, call.stopped ?? e.message);
  } finally {
    over = await call.end();
    if (from) {
      seconds = Math.round((Date.now() - from) / 1000);
      await sleep(2500);
      usage = (await page.evaluate(() => window.__usage).catch(() => [])).map((u) => ({ id: u.id, usage: usageNumbers(u.usage) }));
    }
    await context.close(); // Closes the connection too, if the button did not work.
    if (REHEARSE && !ready && results.every((x) => x.ok)) check(name, "everything up to the call works", false);
  }
  if (!from) return null;
  check(name, "the call was ended properly", over, over ? "" : "the server did not confirm it; the browser was closed, and the reservation stays counted");
  const missing = notShown(scenario, timeline(), config.context), unsure = notVerified(config, timeline());
  check(name, config.context === "full" ? "no provider error" : "bounded context worked, without a fallback", missing.length === 0, missing.join("; "));
  if (CONFIG) check(name, "the provider used this model and effort", unsure.length === 0, unsure.join("; "));
  else if (unsure.length) console.log(`   not verified: ${unsure.join("; ")}`);
  return { session, seconds, usage, timeline: timeline() };
}

/** Provider's own numbers next to the recorded ones, reply by reply and field by field. */
async function reconcile(name, r) {
  const api = `${MASTRA}/api/observability/traces`, spans = [];
  for (const t of (await (await fetch(`${api}?page=0&perPage=100&sessionId=${r.session}`)).json()).spans ?? []) spans.push(...(await (await fetch(`${api}/${t.traceId}`)).json()).spans);
  const recorded = [...new Map(spans.filter((s) => s.name === "realtime.response").map((s) => [s.spanId, s.metadata ?? {}])).values()], byId = new Map(recorded.map((m) => [m.responseId, m])), x = reconcileUsage(r.usage, recorded);
  for (const u of r.usage) { const m = byId.get(u.id); console.log(`   ${String(m?.category ?? "?").padEnd(13)} provider: ${JSON.stringify(u.usage)}${m?.inputReported ? ` | input UNKNOWN (reported: ${m.inputReported})` : ""} | ${m?.selectedKinds ?? "no conversation"}`); }
  const unknown = recorded.filter((m) => m.inputReported).length;
  console.log(`   recorded: ${recorded.length} replies; input unknown in ${unknown}${unknown ? ": their cost is missing, not zero" : ""}${x.notSent.length ? `; never sent by the provider in some reply: ${x.notSent.join(", ")}` : ""}${x.withoutUsage.length ? `; no usage at all: ${x.withoutUsage.length}` : ""}`);
  check(name, "every recorded token count is the one the provider sent", x.ok, [...x.differences.map((d) => `${d.field}: ${d.provider} / ${d.recorded}`), ...(x.onlyProvider.length ? [`${x.onlyProvider.length} replies not recorded`] : []), ...(x.onlyRecorded.length ? [`${x.onlyRecorded.length} recorded replies the browser did not see`] : []), ...(x.matched ? [] : ["nothing to compare"])].join("; "));
  return x;
}

const calls = {};
let crashed = null, done = 0;
try {
  for (const name of ONLY) {
    const r = await run(name);
    if (r === "ready") { done++; continue; }
    if (r) {
      calls[name] = r;
      r.reconciliation = r.session ? await reconcile(name, r) : null;
      if (!r.session) check(name, "there is a session to compare", false);
      done++;
    }
    // One problem ends the whole run: the next call would cost money without an answer to it.
    if (results.some((x) => !x.ok)) break;
  }
} catch (e) {
  crashed = e.message;
}
await browser.close().catch(() => undefined);
await pool.end().catch(() => undefined);
await web.stop();
stopServer();
const end = outcome({ rehearse: REHEARSE, wanted: ONLY.length, done, results, crashed });
if (!REHEARSE) {
  const file = `.smoke/bounded-context-${arg("label", CONFIG || "run")}.json`;
  await writeFile(file, JSON.stringify({ at: new Date().toISOString(), config: { name: CONFIG || null, ...config }, scenarios: ONLY, results, calls }, null, 1));
  console.log(`Report: ${file}`);
}
console.log(end.text);
process.exit(end.code);

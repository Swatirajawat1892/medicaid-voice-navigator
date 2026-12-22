// PAID. Does OpenAI accept what bounded context sends, and are the right answers saved? One short call for each scenario.
// REAL: Chrome, WebRTC, OpenAI Realtime and transcription, Mastra, PostgreSQL (test database). SYNTHETIC: the caller (TTS) and the application.
// Not a human microphone test. VOICE_CONTEXT=bounded is set for the server this script starts, and nowhere else.
// Needs: npm run build:web, npm run db:test:up, the port of MASTRA_BASE_URL free.
// Usage: npm run test:paid:plan -- bounded-context                       costs of all scenarios, starts nothing
//        npm run test:paid:plan -- bounded-context --rehearse [--only=x] FREE: everything except the call, without a key
//        npm run test:paid -- bounded-context --only=references --paid --max-usd=N     after the owner approved exactly this
//        ... --rehearse --fake-provider [--fault=x]                      FREE: the whole call, with a stand-in for OpenAI on this computer
//        --config=mini-minimal: one configuration of the model benchmark instead (scripts/testing/benchmark.mjs). Each call is recorded
//        in .smoke/benchmark for `npm run benchmark:report`. A repetition is a new run with a new approval.
// Ends the call at once after a provider error, a failed reply, a fallback to the whole conversation, a wrong save or the time limit. Repeats nothing.
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import OpenAI from "openai";
import { chromium } from "playwright-core";
import { loadTestDatabaseTarget } from "../../src/config/database.ts";
import { openPaidRun, PAID_DEFAULTS, PaidRun } from "../../src/cost/budget.ts";
import { providerUsage } from "../../src/observability/usage.ts";
import { createPool } from "../../src/server/db/pool.ts";
import { compareSession } from "../../src/config/realtime-models.ts";
import { DEFAULT_PRICES, estimate } from "../../src/cost/pricing.ts";
import { sessionFrom } from "../../src/cost/report.ts";
import { CONFIGS, configOf, notVerified, reservePerMinute, settingsFor } from "../testing/benchmark.mjs";
import { extraOf, failures, inputFingerprint, metricsOf, notPlayed } from "../testing/benchmark-measure.mjs";
import { codeVersion, saveRun, updateRun } from "../testing/benchmark-store.mjs";
import { callEnded, createCall, outcome, reportedSession } from "../testing/live-call.mjs";
import { FAULTS, fakePeerConnection, MISTAKE, startFakeRealtime } from "../testing/fake-realtime.mjs";
import { createCaller, createJudge, mustStop, notShown, reconcileUsage, SCENARIOS, SCENARIOS_VERSION, spellingPhrases, usageNumbers } from "../testing/live-scenarios.mjs";
import { LOCAL_ONLY, localOnly, startTestServer } from "./_test-server.mjs";

const arg = (n, d) => (process.argv.find((a) => a.startsWith(`--${n}=`)) ?? `--${n}=${d}`).split("=").slice(1).join("=");
/** All of them in a plan. A live run has to name what was approved. */
const ONLY = arg("only", process.argv.includes("--paid") ? "references" : Object.keys(SCENARIOS).join()).split(",");
if (ONLY.some((n) => !Object.hasOwn(SCENARIOS, n))) { console.error(`Unknown scenario. Known: ${Object.keys(SCENARIOS).join(", ")}`); process.exit(1); }
/** Without a name: the application's model as it is, with bounded context. */
const CONFIG = arg("config", ""), config = CONFIG ? configOf(CONFIG) : { ...CONFIGS.today, context: "bounded" };
if (!config) { console.error(`Unknown configuration. Known: ${Object.keys(CONFIGS).join(", ")}, each also with ":full" or ":text".`); process.exit(1); }
const RATE = reservePerMinute(config.model, DEFAULT_PRICES);
const FREE = process.argv.includes("--rehearse") && !process.argv.includes("--paid");
/** Free as well, but with the whole call: only OpenAI is replaced, by scripts/testing/fake-realtime.mjs. */
const FAKE = FREE && process.argv.includes("--fake-provider"), REHEARSE = FREE && !FAKE, FAULT = FAKE ? arg("fault", "") || null : null;
if (FAULT && ![...FAULTS, MISTAKE].includes(FAULT)) { console.error(`Unknown fault. Known: ${FAULTS.join(", ")}`); process.exit(1); }
const REHEARSED = path.join(".smoke", "rehearsal", String(process.pid));
const paid = FAKE ? new PaidRun({ script: "rehearsal", file: path.join(REHEARSED, "ledger.jsonl"), limits: { ...PAID_DEFAULTS, maxUsd: 5 } }) : REHEARSE ? null : openPaidRun({ script: "bounded-context-check", scenarios: ONLY.map((id) => ({ id, title: `${CONFIG ? `[${CONFIG}: ${config.model}, effort ${config.effort ?? "default"}, ${config.context} context, ${config.input}] ` : ""}${SCENARIOS[id].title}`, calls: 1, minutes: SCENARIOS[id].minutes, usdPerMinute: RATE })) });

const MASTRA = process.env.MASTRA_BASE_URL ?? "http://localhost:4111", CHROME = process.env.CHROME ?? (process.platform === "win32" ? "C:/Program Files/Google/Chrome/Application/chrome.exe" : "/usr/bin/google-chrome");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
/** Benchmark records of this run. Each exists from the moment its call starts, as a failed one, and passes only when all evidence is in. */
const records = [];
const check = (scenario, what, ok, detail = "") => { results.push({ scenario, what, ok: Boolean(ok), detail }); console.log(`${ok ? "PASS" : "FAIL"} [${scenario}] ${what}${detail ? ` (${detail})` : ""}`); };

// ---------- speech of the caller: reused, and made before any call starts ----------
const file = (text) => `.smoke/clips/application/${createHash("sha256").update(text).digest("hex").slice(0, 16)}.wav`;
const clips = new Map();
/** Speech played backwards: sounds like a voice, has no words, and is the same every time. */
const NOISE = "The children were playing in the garden and laughing all afternoon long.";
const spokenIn = (s) => s.steps.flatMap((x) => [x.say, x.cut, x.request?.answer, ...(x.spell ? spellingPhrases(x.spell.name) : []), x.noise && NOISE].filter(Boolean));
await mkdir(".smoke/clips/application", { recursive: true });
// An approved benchmark call is that call only. Speech that is missing would cost extra, so it needs to be asked for.
if (CONFIG && paid && !FAKE && !process.argv.includes("--make-audio")) {
  const missing = [];
  for (const text of new Set(ONLY.flatMap((n) => spokenIn(SCENARIOS[n])))) if (!(await readFile(file(text)).catch(() => null))) missing.push(text);
  if (missing.length) { console.error(`Not recorded yet: ${missing.map((t) => `"${t}"`).join(", ")}. Making it costs money: add --make-audio after approval. Nothing was started.`); process.exit(2); }
}
for (const text of new Set(ONLY.flatMap((n) => spokenIn(SCENARIOS[n])))) {
  const old = await readFile(file(text)).catch(() => null);
  if (old) { clips.set(text, old.toString("base64")); continue; }
  if (FREE) { console.log(`   not recorded yet, would be paid for: "${text}"`); continue; }
  paid.tts(text);
  const r = await new OpenAI({ maxRetries: 0 }).audio.speech.create({ model: "gpt-4o-mini-tts", voice: "coral", input: text, response_format: "wav", instructions: "Speak clearly, at a normal conversational pace." });
  const buf = Buffer.from(await r.arrayBuffer());
  await writeFile(file(text), buf);
  clips.set(text, buf.toString("base64"));
}

// ---------- servers of its own ----------
if (await fetch(`${MASTRA}/api/tools`).then(() => true, () => false)) throw new Error(`Another voice server uses ${MASTRA}. Stop it, or use a worktree with its own ports.`);
const fake = FAKE ? await startFakeRealtime({ fault: FAULT, model: config.model, effort: config.effort ?? "low" }) : null;
const web = await startTestServer(3056), log = [];
/** The stand-in only exists for the voice server of a rehearsal. */
const toFake = fake ? { REHEARSAL_PROVIDER_PORT: String(fake.port), NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${new URL("../testing/fake-route.mjs", import.meta.url).href}`.trim() } : {};
const server = spawn(process.execPath, [path.join("node_modules", "mastra", "dist", "index.js"), "dev"], { env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== "OPENAI_REALTIME_REASONING")), ...settingsFor(config), ...(FREE ? { MASTRA_OFFLINE: "true", MASTRA_AUTO_REFRESH_PROVIDERS: "false" } : {}), ...toFake, APP_ORIGINS: web.url, DATABASE_URL: loadTestDatabaseTarget().url, MASTRA_TELEMETRY_DISABLED: "1" }, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
for (const s of [server.stdout, server.stderr]) s.on("data", (d) => log.push(String(d)));
const stopServer = () => { try { if (process.platform === "win32") server.kill(); else process.kill(-server.pid, "SIGTERM"); } catch { /* already gone */ } };
process.on("exit", stopServer);
for (let i = 0; !(await fetch(`${MASTRA}/api/tools`).then((r) => r.ok, () => false)); i++) {
  if (i > 120) throw new Error(`The voice server did not start: ${log.join("").slice(-400)}`);
  await sleep(500);
}

const started = await chromium.launch({ executablePath: CHROME, headless: true, args: ["--autoplay-policy=no-user-gesture-required", "--use-fake-ui-for-media-stream", ...(FREE ? LOCAL_ONLY : [])] });
const browser = FREE ? localOnly(started) : started;

/** What happened to the application, revision by revision. Field names and record IDs, no values. */
const pool = createPool(loadTestDatabaseTarget(), { max: 1 });
const history = async (id) => (await pool.query("SELECT event_type, affected_field_id, affected_record_id, resulting_revision FROM application_events WHERE application_id = $1 ORDER BY id", [id])).rows.map((x) => ({ type: x.event_type, fieldId: x.affected_field_id, recordId: x.affected_record_id, revision: x.resulting_revision }));

/** Returns null if it could not be prepared or, in a rehearsal, "ready". */
async function run(name) {
  const scenario = SCENARIOS[name], context = await browser.newContext({ permissions: ["microphone"], viewport: { width: 1180, height: 1000 } }), seen = new Map();
  if (fake) await context.addInitScript(fakePeerConnection);
  await context.addInitScript(() => {
    const ac = new AudioContext({ sampleRate: 48000 }), dest = ac.createMediaStreamDestination(), floor = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate), ch = floor.getChannelData(0);
    // The same background noise in every call.
    for (let i = 0, x = 1; i < ch.length; i++) { x = (x * 48271) % 2147483647; ch[i] = ((x / 2147483647) * 2 - 1) * 0.002; }
    const loop = ac.createBufferSource();
    Object.assign(loop, { buffer: floor, loop: true });
    loop.connect(dest);
    loop.start();
    window.__say = async (b64) => { await ac.resume(); const s = ac.createBufferSource(); s.buffer = await ac.decodeAudioData(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer); s.connect(dest); s.start(); };
    window.__noise = async (b64) => { await ac.resume(); const a = await ac.decodeAudioData(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer), r = ac.createBuffer(1, a.length, a.sampleRate), f = a.getChannelData(0), t = r.getChannelData(0); for (let i = 0; i < f.length; i++) t[i] = f[f.length - 1 - i] * 0.5; const s = ac.createBufferSource(); s.buffer = r; s.connect(dest); s.start(); };
    navigator.mediaDevices.getUserMedia = async () => { await ac.resume(); return dest.stream; };
    // What the provider itself reports, next to what our server recorded. Only the usage object is kept, never the event.
    window.__usage = [];
    // Only this channel gets the session's configuration; our server's connection never did (17 recorded calls). Two words of it are kept.
    window.__session = [];
    // What the assistant said, as the caller hears it: in this page's memory only, never written anywhere. SYNTHETIC calls.
    window.__heard = [];
    const word = (v) => (typeof v === "string" ? v.slice(0, 60) : null);
    const create = RTCPeerConnection.prototype.createDataChannel;
    RTCPeerConnection.prototype.createDataChannel = function (...a) {
      const channel = create.apply(this, a);
      // An empty update changes nothing; the provider answers with the whole effective configuration.
      window.__askSession = () => channel.send(JSON.stringify({ type: "session.update", session: { type: "realtime" } }));
      channel.addEventListener("message", (m) => {
        try {
          const e = JSON.parse(m.data);
          if (e.type === "response.done") {
            const u = { id: e.response?.id, usage: e.response?.usage ?? null }; window.__usage.push(u); void window.__spent?.(u);
            const words = (e.response?.output ?? []).flatMap((o) => o.content ?? []).map((c) => c.transcript).filter((x) => typeof x === "string").join(" ");
            if (words) window.__heard.push(words);
          }
          if (e.type === "session.created" || e.type === "session.updated") window.__session.push({ model: word(e.session?.model), effort: word(e.session?.reasoning?.effort) });
        } catch { /* not ours */ }
      });
      return channel;
    };
  });
  const page = await context.newPage();
  if (fake) {
    await page.exposeFunction("__toProvider", (s) => fake.fromPage(JSON.parse(s)));
    await page.exposeFunction("__providerReady", () => fake.connect((s) => { void page.evaluate((x) => window.__fromProvider?.(x), s).catch(() => undefined); }));
  }
  /** Plays the recording. In a full rehearsal the stand-in is told the words, and what a good model does with them. */
  const speak = (text, model = []) => (fake ? fake.says(text, model) : page.evaluate((b) => window.__say(b), clips.get(text)));
  let snap = null, reserved = null, from = 0;
  const call = createCall({
    minutes: scenario.minutes,
    hangUp: async () => {
      try { await page.getByRole("button", { name: "End voice" }).click({ timeout: 4000 }); } catch (e) { console.log(`   "End voice" could not be clicked: ${String(e.message).split("\n").slice(0, 12).join(" | ")}`); throw e; }
    },
    isOver: async () => { for (const t = Date.now() + 12_000; Date.now() < t && !callEnded(snap); await sleep(100)); return callEnded(snap); },
    settle: (over) => paid.settle(reserved, over),
    onStop: (why) => console.log(`STOP [${name}] ${why}`),
  });
  // A second brake next to the time limit. Input that is not reported is missing here, so the time limit stays the real one.
  let usd = 0;
  await page.exposeFunction("__spent", (u) => { const x = providerUsage({ type: "response.done", response: { id: u.id, usage: u.usage } }); usd += (x && estimate(DEFAULT_PRICES, config.model, x.usage).usd) || 0; if (paid && usd >= paid.limits.maxUsd) call.halt(`budget: about $${usd.toFixed(2)} used`); });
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
  let usage = [], session = null, seconds = 0, over = true, ready = false, caller = null, result = null, failed = null, input = null, judge = null, appId = null, effective = null, revisions = [], changes = [], record = null;
  try {
    await page.goto(`${web.url}/application`);
    await page.getByRole("button", { name: scenario.start === "example" ? "Start with the example family" : "Start a new application" }).click();
    await page.locator(".save.saved").waitFor();
    const id = appId = new URL(page.url()).searchParams.get("id");
    const api = (p, body) => page.evaluate(async ([url, b]) => { const r = await fetch(url, b === null ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }); return r.json(); }, [`/api/applications/${id}${p}`, body ?? null]);
    const view = async () => (await api("")).view;
    const command = async (c) => { const r = await api("/commands", { commandId: randomUUID(), expectedRevision: (await view()).revision, command: c }); if (!r.ok) throw new Error(`${c.type}: ${r.code}`); return r; };
    await scenario.setup({ view, command });
    const before = await view();
    judge = createJudge(scenario, before);
    input = inputFingerprint(scenario, before, Object.fromEntries(spokenIn(scenario).map((x) => [x, clips.has(x) ? createHash("sha256").update(clips.get(x)).digest("hex") : "not recorded"])));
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
    reserved = paid.begin(scenario.minutes, { usdPerMinute: RATE }); // Throws if a limit is reached: then no call starts.
    from = Date.now();
    if (CONFIG) {
      const run = { kind: fake ? "rehearsed" : "live", configName: CONFIG, config, scenario: name, scenarios: SCENARIOS_VERSION, at: new Date(from).toISOString(), ...codeVersion(), input, seconds: 0, result: notPlayed(scenario), error: "the call did not finish", timeline: [], notVerified: [], ended: false, cost: null, reconciliation: null, missingReferences: [], failedChecks: [], runner: "broke off during the call" };
      record = { file: fake ? saveRun(run, REHEARSED) : saveRun(run), run };
      records.push(record);
    }
    call.start();
    await page.getByRole("button", { name: "Start voice" }).click();
    await until(() => snap?.session?.sidebandStatus === "open", 20_000, "the voice connection");
    session = snap.session.sessionId;
    // Before the caller says anything. The server has asked for the greeting by now; nothing else is started until this is known.
    effective = await reportedSession({ reports: () => page.evaluate(() => window.__session), compare: (s) => compareSession({ model: config.model, ...(config.effort ? { reasoningEffort: config.effort } : {}) }, s), ask: () => page.evaluate(() => window.__askSession()) });
    const doubt = notVerified(config, effective ? [effective] : []);
    console.log(`   provider's configuration: ${effective ? `${effective.model}, effort ${effective.effort}` : "not reported"}`);
    if (CONFIG && doubt.length) { call.halt(`configuration not verified: ${doubt.join("; ")}`); throw new Error(call.stopped); }
    await settled();
    const requests = (after) => timeline().filter((e) => e.seq > after && e.kind === "response_requested").length;
    caller = createCaller(scenario, judge, {
      view, history: () => history(id), mark: last, heard: async () => page.evaluate(() => window.__heard.at(-1) ?? ""),
      // What the page shows as the current question: the same for every model.
      focus: async () => snap?.conversation?.key ?? null,
      say: async (step, cut) => {
        const mark = last();
        await speak(step.say, step.model);
        await until(() => timeline().some((e) => e.seq > mark && e.kind === "turn_decided"), 15_000, `the turn "${step.say}"`);
        if (!cut) { await settled(mark); return {}; }
        await until(() => timeline().some((e) => e.seq > mark && e.kind === "model_audio_started"), 15_000, "the reply that is to be interrupted");
        await sleep(500);
        const at = last();
        await speak(cut);
        await until(() => timeline().some((e) => e.seq > at && e.kind === "turn_decided"), 15_000, `the turn "${cut}"`);
        await settled(at);
        return { interrupted: timeline().some((e) => e.seq > at && e.kind === "model_audio_interrupted") };
      },
      noise: async () => { const mark = last(); if (fake) await fake.says(""); else await page.evaluate((b) => window.__noise(b), clips.get(NOISE)); await sleep(fake ? 1000 : 8000); if (requests(mark)) await settled(mark); },
      silence: async () => { const mark = last(); await sleep(fake ? 1000 : 8000); return requests(mark); },
      // Through the web API with the page's own rights, not by clicking.
      edit: async (key, raw) => { const i = key.indexOf("/"), address = i < 0 ? { fieldId: key, recordId: null } : { recordId: key.slice(0, i), fieldId: key.slice(i + 1) }, p = await command({ type: "propose", address, raw }); await command({ type: "confirm", address, candidateId: p.candidateId }); },
    }, {
      onStep: (step, found) => { check(name, `${step.say ? `"${step.say}"` : Object.keys(step)[0]}: exactly the right answers are saved`, true); if (found.transient.length) console.log(`   wrong proposals so far, not saved: ${found.transient.join("; ")}`); },
      onWrong: (why) => call.halt(`wrong save: ${why}`),
    });
    await caller.run();
    result = await caller.result();
    check(name, "the scenario was completed", result.finished, result.problems.join("; "));
  } catch (e) {
    check(name, REHEARSE ? "everything up to the call works" : "the call was completed", false, (failed = call.stopped ?? e.message));
    result = await caller?.result().catch(() => null) ?? null;
  } finally {
    over = await call.end();
    if (from) {
      seconds = Math.round((Date.now() - from) / 1000);
      await sleep(2500);
      if (appId && judge) {
        try {
          const events = await history(appId);
          revisions = judge.revisions(events);
          const v = await page.evaluate(async (url) => (await (await fetch(url)).json()).view, `/api/applications/${appId}`);
          changes = judge.changes(v);
          // After the call is over: what a late reply saved would otherwise be missed.
          judge.step(caller?.current ?? {}, v, events);
          if (judge.last.saves.length) check(name, "nothing wrong is saved when the call is over", false, judge.last.saves.join("; "));
        } catch (e) { check(name, "the history of the application could be read", false, e.message); }
      }
      usage = (await page.evaluate(() => window.__usage).catch(() => [])).map((u) => ({ id: u.id, usage: usageNumbers(u.usage) }));
    }
    await context.close(); // Closes the connection too, if the button did not work.
    if (REHEARSE && !ready && results.every((x) => x.ok)) check(name, "everything up to the call works", false);
  }
  if (!from) return null;
  check(name, "the call was ended properly", over, over ? "" : "the server did not confirm it; the browser was closed, and the reservation stays counted");
  const missing = notShown(scenario, timeline(), config.context), unsure = notVerified(config, effective ? [effective] : []);
  check(name, config.context === "full" ? "no provider error" : "bounded context worked, without a fallback", missing.length === 0, missing.join("; "));
  if (CONFIG) check(name, "the provider used this model and effort", unsure.length === 0, unsure.join("; "));
  else if (unsure.length) console.log(`   not verified: ${unsure.join("; ")}`);
  if (result) console.log(`   caller: ${result.turns} turns, ${result.repeats} repetitions, ${result.denials} denials; ${result.accuracy.correct} of ${result.accuracy.expected} answers right, ${result.accuracy.firstAttempt} at the first attempt (${result.requestRepeats} requests repeated, ${result.answersToQuestions} questions answered); wrong proposals that were not saved: ${result.transient.length}`);
  return { session, seconds, usage, timeline: timeline(), result, error: failed, ended: over, notVerified: unsure, missingReferences: missing, effective, revisions, changes, record };
}

/** Provider's own numbers next to the recorded ones, reply by reply and field by field. */
async function reconcile(name, r) {
  if (FAULT === "traces") throw new Error("the traces could not be read");
  const api = `${MASTRA}/api/observability/traces`, spans = [];
  // Every page: a long call has more traces than fit on one.
  for (let page = 0, seen = new Set(); page < 100; page++) {
    const list = (await (await fetch(`${api}?page=${page}&perPage=100&sessionId=${r.session}`)).json()).spans ?? [];
    const fresh = list.filter((t) => !seen.has(t.traceId));
    for (const t of fresh) { seen.add(t.traceId); spans.push(...(await (await fetch(`${api}/${t.traceId}`)).json()).spans); }
    if (list.length < 100 || fresh.length === 0) break;
  }
  const recorded = [...new Map(spans.filter((s) => s.name === "realtime.response").map((s) => [s.spanId, s.metadata ?? {}])).values()], byId = new Map(recorded.map((m) => [m.responseId, m])), x = reconcileUsage(r.usage, recorded);
  for (const u of r.usage) { const m = byId.get(u.id); console.log(`   ${String(m?.category ?? "?").padEnd(13)} provider: ${JSON.stringify(u.usage)}${m?.inputReported ? ` | input UNKNOWN (reported: ${m.inputReported})` : ""} | ${m?.selectedKinds ?? "no conversation"}`); }
  const unknown = recorded.filter((m) => m.inputReported).length;
  console.log(`   recorded: ${recorded.length} replies; input unknown in ${unknown}${unknown ? ": their cost is missing, not zero" : ""}${x.notSent.length ? `; never sent by the provider in some reply: ${x.notSent.join(", ")}` : ""}${x.withoutUsage.length ? `; no usage at all: ${x.withoutUsage.length}` : ""}`);
  x.why = [...x.differences.map((d) => `${d.field}: ${d.provider} / ${d.recorded}`), ...(x.onlyProvider.length ? [`${x.onlyProvider.length} replies not recorded`] : []), ...(x.onlyRecorded.length ? [`${x.onlyRecorded.length} recorded replies the browser did not see`] : []), ...(x.repeated.length ? [`${x.repeated.length} replies twice`] : []), ...(x.matched ? [] : ["nothing to compare"])].join("; ");
  check(name, "every recorded token count is the one the provider sent", x.ok, x.why);
  const span = spans.filter((s) => s.name === "voice.session").at(-1);
  r.cost = span ? (({ usd, status, range, transcriptionUsd, inputUnknown, tokens, responses }) => ({ usd, status, range, transcriptionUsd, inputUnknown, tokens, responses }))(sessionFrom(span)) : null;
  return x;
}

/** Puts what is known about the call into its record. Whether it passes is decided at the very end. */
function complete(scenario, r) {
  if (!r.record) return;
  const { usage, timeline: t, result, error, ...rest } = r;
  r.record.run = { ...r.record.run, session: rest.session, seconds: rest.seconds, result: result ?? r.record.run.result, error: error ?? (result ? null : "the caller never spoke"), timeline: t, notVerified: rest.notVerified, ended: rest.ended, missingReferences: rest.missingReferences, effective: rest.effective, revisions: rest.revisions, changes: rest.changes, cost: rest.cost ?? null, reconciliation: rest.reconciliation ?? null, usage, runner: "broke off after the call" };
  // What the caller's help cost, at list prices like the rest. A reply without usable numbers makes it unknown.
  const usageOf = new Map(usage.map((u) => [u.id, u.usage])), costOf = (id) => { const x = usageOf.get(id) ? providerUsage({ type: "response.done", response: { id, usage: usageOf.get(id) } }) : null; return x ? (estimate(DEFAULT_PRICES, config.model, x.usage).usd ?? null) : null; };
  r.record.run.extra = extraOf(r.record.run, costOf);
  r.record.completed = true;
  updateRun(r.record.file, r.record.run);
  delete r.record;
}

const calls = {};
const failedOf = (name) => results.filter((x) => x.scenario === name && !x.ok).map((x) => `${x.what}${x.detail ? `: ${x.detail}` : ""}`);
let crashed = null, done = 0;
try {
  for (const name of ONLY) {
    const r = await run(name);
    if (r === "ready") { done++; continue; }
    if (r) {
      calls[name] = r;
      try {
        r.reconciliation = r.session ? await reconcile(name, r) : null;
        if (!r.session) check(name, "there is a session to compare", false);
      } catch (e) {
        check(name, "the provider's usage could be compared", false, e.message);
      }
      complete(name, r);
      done++;
    }
    // One problem ends the whole run: the next call would cost money without an answer to it.
    if (results.some((x) => !x.ok)) break;
  }
} catch (e) {
  crashed = e.message;
}
for (const [what, stop] of [["browser", () => browser.close()], ["database", () => pool.end()], ["web server", () => web.stop()], ["voice server", () => stopServer()], ["stand-in", () => fake?.stop()]]) {
  try { await stop(); } catch (e) { crashed ??= `${what}: ${e.message}`; }
}
for (const x of records) {
  x.run = { ...x.run, failedChecks: failedOf(x.run.scenario), runner: crashed ? `failed: ${crashed}` : x.completed ? "finished" : "did not complete the record" };
  updateRun(x.file, x.run);
  const { latencies, ...m } = metricsOf(x.run), why = failures(x.run);
  console.log(`BENCHMARK [${x.run.scenario}] ${why.length ? `FAILS: ${why.join("; ")}` : "passes the acceptance criteria"}\n   ${JSON.stringify(m)}; ${latencies.length} latencies; record: ${x.file}`);
  if (why.length) check(x.run.scenario, "the acceptance criteria of the benchmark", false, `${why.length} reasons`);
}
const end = outcome({ rehearse: REHEARSE, wanted: ONLY.length, done, results, crashed });
if (!REHEARSE) {
  const file = fake ? path.join(REHEARSED, "report.json") : `.smoke/bounded-context-${arg("label", CONFIG || "run")}.json`;
  await writeFile(file, JSON.stringify({ at: new Date().toISOString(), config: { name: CONFIG || null, ...config }, scenarios: ONLY, results, calls }, null, 1));
  console.log(`Report: ${file}`);
}
if (fake) {
  console.log(`FULL REHEARSAL with a stand-in for OpenAI${FAULT ? ` and the fault "${FAULT}"` : ""}. Nothing was sent to OpenAI and nothing was spent. Says nothing about the real provider.`);
  console.log(`   calls: ${fake.calls}, hang-ups: ${fake.hungUp}, reserved at the end: $${paid.usd.toFixed(2)}; ${paid.summary()}`);
}
console.log(end.text);
// Like every free run of a paid script: 2 if everything is as it should be.
process.exit(fake && end.code === 0 ? 2 : end.code);

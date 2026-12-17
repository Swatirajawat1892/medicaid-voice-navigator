// TASK-OBS-001: a real voice call against the isolated servers that are already running, to fill and check telemetry.
// REAL: Chrome, WebRTC, OpenAI Realtime, transcription, Mastra, PostgreSQL. SYNTHETIC: the caller (TTS speech, generated noise).
// Not a human microphone test.
// Needs: npm run obs:db:up, npm run dev:mastra, npm run obs:dev:web, OPENAI_API_KEY, Chrome.
// Usage: node --env-file=.env scripts/observability/voice-eval.mjs [--label=on] [--calls=1] [--replace]
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import OpenAI from "openai";
import { chromium } from "playwright-core";
import { openPaidRun } from "../../src/cost/budget.ts";
import { callEnded } from "../testing/live-call.mjs";

const arg = (n, d) => (process.argv.find((a) => a.startsWith(`--${n}=`)) ?? `--${n}=${d}`).split("=").slice(1).join("=");
const LABEL = arg("label", "run");
const REPLACE = process.argv.includes("--replace");
const CALLS = Number(arg("calls", "1"));
const paid = openPaidRun({ script: "observability voice-eval", scenarios: [{ id: "calls", title: "real calls to fill telemetry", calls: CALLS * (REPLACE ? 2 : 1), minutes: CALLS * (REPLACE ? 2.5 : 2) }] });
const WEB = (process.env.APP_ORIGINS ?? "http://localhost:3001").split(",")[0];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms, what) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(60); } throw new Error(`timed out: ${what}`); };

const tts = new OpenAI();
await mkdir(".smoke/clips/application", { recursive: true });
async function clip(text) {
  const file = `.smoke/clips/application/${createHash("sha256").update(text).digest("hex").slice(0, 16)}.wav`;
  try { return (await readFile(file)).toString("base64"); } catch { /* not made yet */ }
  paid.tts(text);
  const r = await tts.audio.speech.create({ model: "gpt-4o-mini-tts", voice: "coral", input: text, response_format: "wav", instructions: "Speak clearly, at a normal conversational pace." });
  const buf = Buffer.from(await r.arrayBuffer());
  await writeFile(file, buf);
  return buf.toString("base64");
}

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome", headless: true, args: ["--autoplay-policy=no-user-gesture-required", "--use-fake-ui-for-media-stream"] });
const context = await browser.newContext({ permissions: ["microphone"], viewport: { width: 1180, height: 1000 } });
await context.addInitScript(() => {
  const ctx = new AudioContext({ sampleRate: 48000 });
  const dest = ctx.createMediaStreamDestination();
  const floor = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
  const ch = floor.getChannelData(0);
  for (let i = 0; i < ch.length; i++) ch[i] = (Math.random() * 2 - 1) * 0.002;
  const loop = ctx.createBufferSource();
  Object.assign(loop, { buffer: floor, loop: true });
  loop.connect(dest);
  loop.start();
  const play = (buffer) => { const s = ctx.createBufferSource(); s.buffer = buffer; s.connect(dest); s.start(); return buffer.duration; };
  const decode = (b64) => ctx.decodeAudioData(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer);
  window.__say = async (b64) => { await ctx.resume(); return play(await decode(b64)); };
  window.__noise = async (b64) => {
    await ctx.resume();
    const src = await decode(b64);
    const rev = ctx.createBuffer(1, src.length, src.sampleRate);
    const a = src.getChannelData(0), b = rev.getChannelData(0);
    for (let i = 0; i < a.length; i++) b[i] = a[a.length - 1 - i] * 0.5;
    return play(rev);
  };
  navigator.mediaDevices.getUserMedia = async () => { await ctx.resume(); return dest.stream; };
});

// transcription: end of speech to transcript. server: our own work from the transcript to the request for a reply.
// provider: from that request to the first audio. All from the server's timeline, which exists with and without observability.
const latency = { firstAudible: [], interruption: [], transcription: [], server: [], provider: [] };
function split(events) {
  let stopped = null, decided = null, requested = null;
  for (const e of events) {
    if (e.kind === "user_speech_started") stopped = decided = requested = null;
    else if (e.kind === "user_speech_stopped") stopped = e.atMs;
    else if (e.kind === "turn_decided" && e.status === "accepted") { decided = e.atMs; if (stopped !== null) latency.transcription.push(e.atMs - stopped); }
    else if (e.kind === "response_requested") { if (decided !== null) latency.server.push(e.atMs - decided); decided = null; requested = e.atMs; }
    else if (e.kind === "model_audio_started" && requested !== null) { latency.provider.push(e.atMs - requested); requested = null; }
  }
}
const sessions = [];

async function call(n) {
  const paidCall = paid.begin(2);
  const page = await context.newPage();
  let snap = null;
  const seen = new Map(), measured = new Map();
  page.on("response", async (r) => {
    if (!r.url().endsWith("/state") || !r.ok()) return;
    snap = await r.json().catch(() => snap);
    for (const e of snap.timeline) seen.set(e.seq, e);
    for (const m of snap.clientMetrics) measured.set(`${m.kind}:${m.atMs}`, m);
  });
  const timeline = () => [...seen.values()].sort((a, b) => a.seq - b.seq);
  const last = () => timeline().at(-1)?.seq ?? 0;
  const settled = async (after = 0) => {
    await waitFor(() => {
      const t = timeline().filter((e) => e.seq > after);
      const started = t.filter((e) => e.kind === "model_audio_started").at(-1);
      const requested = t.filter((e) => ["response_requested", "response_created", "tool_executed"].includes(e.kind)).at(-1);
      const finished = t.filter((e) => ["model_audio_delivered", "model_audio_interrupted"].includes(e.kind)).at(-1);
      return started && finished && finished.seq > started.seq && (!requested || requested.seq < finished.seq);
    }, 40_000, "the assistant to finish");
    await sleep(500);
  };
  const say = async (text, { wait = true } = {}) => {
    const mark = last();
    await page.evaluate((b) => window.__say(b), await clip(text));
    if (wait) {
      await waitFor(() => timeline().some((e) => e.seq > mark && e.kind === "turn_decided"), 20_000, "the turn to be decided");
      await settled(mark);
    }
    console.log(`   said: ${text}  -> ${snap.conversation?.kind}:${snap.conversation?.key ?? snap.conversation?.listId} r${snap.conversation?.revision}`);
  };
  const start = async (p) => {
    await p.getByRole("button", { name: "Start voice" }).click();
    await waitFor(() => snap?.session?.sidebandStatus === "open", 25_000, "the voice connection");
    await settled();
  };

  await page.goto(`${WEB}/application`);
  await page.getByRole("button", { name: "Start a new application" }).click();
  await page.locator(".save.saved").waitFor();
  const id = new URL(page.url()).searchParams.get("id");
  const api = (path, body) => page.evaluate(async ([url, b]) => { const r = await fetch(url, b === null ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }); return r.json(); }, [`/api/applications/${id}${path}`, body ?? null]);
  const edit = async (command) => { const { view } = await api(""); const r = await api("/commands", { commandId: randomUUID(), expectedRevision: view.revision, command }); if (!r.ok) throw new Error(r.code); return r; };
  const at = (fieldId) => ({ fieldId, recordId: null });

  await start(page);
  sessions.push(snap.session.sessionId);
  await say("I'm the contact person."); // an answer
  await say("Yes, that's correct."); // and its confirmation
  await say("Yes.");
  await say("Maybe, I think so."); // ambiguous confirmation
  await say("Yes, that's correct.");
  await say("No.");
  await say("Yes, that's correct.");
  await say("My first name is Maria.");
  // Cut the read-back off: ask for it again, then talk over it.
  const mark = last();
  await say("What's the next question?", { wait: false });
  await waitFor(() => timeline().some((e) => e.seq > mark && e.kind === "model_audio_started"), 25_000, "the read-back to start");
  await sleep(700);
  await say("Wait, one moment please.");
  await say("Yes, that's correct.");
  // Noise without words.
  const before = last();
  await page.evaluate((b) => window.__noise(b), await clip("No middle name. He doesn't have one."));
  await waitFor(() => timeline().some((e) => e.seq > before && e.kind === "turn_decided"), 20_000, "the noise to be judged").catch(() => console.log("   noise: no turn detected"));
  await sleep(4000);
  // A change on screen while the call goes on (through the web API, in the same browser session).
  const p = await edit({ type: "propose", address: at("applicant.last_name"), raw: "Example" });
  await edit({ type: "confirm", address: at("applicant.last_name"), candidateId: p.candidateId });
  await say("I don't have one.");
  await say("Skip that for now, please.");

  if (REPLACE) {
    const second = await context.newPage();
    let ended = null;
    // Only the last state counts: whether the server ended this call.
    second.on("response", async (r) => { if (r.url().endsWith("/state") && r.ok()) ended = await r.json().catch(() => ended); });
    await second.goto(page.url());
    await second.locator(".save.saved").waitFor();
    const paidSecond = paid.begin(0.5);
    await second.getByRole("button", { name: "Start voice" }).click();
    await waitFor(async () => (await second.getByRole("button", { name: "End voice" }).count()) > 0, 25_000, "the second call");
    await sleep(6000);
    await second.getByRole("button", { name: "End voice" }).click();
    await waitFor(() => callEnded(ended), 8000, "the confirmed end of the second call").catch(() => undefined);
    paid.settle(paidSecond, callEnded(ended));
    await second.close();
  } else await page.getByRole("button", { name: "End voice" }).click();
  await sleep(1500);
  for (const m of measured.values()) (m.kind === "first_audible_after_speech_stopped" ? latency.firstAudible : latency.interruption).push(Math.round(m.valueMs));
  split(timeline());
  await waitFor(() => callEnded(snap), 8000, "the confirmed end of the call").catch(() => undefined);
  paid.settle(paidCall, callEnded(snap)); // Not confirmed: the reservation stays, and no other call starts.
  await page.close();
  console.log(`call ${n} finished`);
}

let failed = null;
try {
  for (let i = 1; i <= CALLS; i++) await call(i);
} catch (e) {
  failed = e.message;
}
await browser.close();
const sum = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? { n: s.length, median: s[Math.floor(s.length / 2)], min: s[0], max: s.at(-1) } : { n: 0 }; };
const report = { label: LABEL, synthetic: true, at: new Date().toISOString(), calls: CALLS, failed, sessions, firstAudibleMs: sum(latency.firstAudible), interruptionToSilenceMs: sum(latency.interruption), transcriptionMs: sum(latency.transcription), serverMs: sum(latency.server), providerMs: sum(latency.provider) };
await writeFile(`.smoke/observability-${LABEL}.json`, JSON.stringify({ ...report, raw: latency }, null, 1));
console.log(JSON.stringify(report, null, 1));
process.exit(failed ? 1 : 0);

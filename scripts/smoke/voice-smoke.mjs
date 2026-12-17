// End-to-end browser voice smoke test (real Chrome, real WebRTC, real OpenAI
// Realtime audio). The microphone is replaced by a test-only getUserMedia
// override that plays SYNTHETIC TTS clips (fictional text) on cue. This is
// machine speech, not a human; results are reported as such.
// Prereqs: npm run dev:mastra, npm run dev:web, node --env-file=.env scripts/smoke/generate-clips.mjs
// Usage:   node --env-file=.env scripts/smoke/voice-smoke.mjs [chromePath]
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import { openPaidRun } from "../../src/cost/budget.ts";
import { callEnded } from "../testing/live-call.mjs";

const paid = openPaidRun({ script: "voice-smoke", scenarios: [{ id: "one", title: "first-name flow, one scenario", calls: 1, minutes: 1.5 }] });

const SCENARIO = (process.argv.find((a) => a.startsWith("--scenario=")) ?? "--scenario=main").split("=")[1];
const CHROME =
  process.argv.slice(2).find((a) => !a.startsWith("--")) ??
  (process.platform === "win32" ? "C:/Program Files/Google/Chrome/Application/chrome.exe" : process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "/usr/bin/google-chrome");
const APP = "http://localhost:3000/";
const KEY = process.env.OPENAI_API_KEY ?? "";
const clips = Object.fromEntries(
  await Promise.all(["name", "bargein", "goahead", "yes", "no", "intro", "ready", "toddler", "babblesrc"].map(async (n) => [n, (await readFile(`.smoke/clips/${n}.wav`)).toString("base64")])),
);

const t0 = Date.now();
const log = [];
const step = (name, ok, extra = {}) => {
  const entry = { atMs: Date.now() - t0, step: name, ok, ...extra };
  log.push(entry);
  console.log(`${ok ? "PASS" : "FAIL"} +${entry.atMs}ms ${name}${Object.keys(extra).length ? " " + JSON.stringify(extra) : ""}`);
  return ok;
};

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: true,
  args: ["--autoplay-policy=no-user-gesture-required", "--use-fake-ui-for-media-stream"],
});
const context = await browser.newContext({ permissions: ["microphone"] });

// Test-only fake microphone: a MediaStream fed by decoded TTS clips.
await context.addInitScript(() => {
  const ctx = new AudioContext({ sampleRate: 48000 });
  const dest = ctx.createMediaStreamDestination();
  // Real microphones always carry a noise floor. Pure digital silence lets the
  // WebRTC encoder stop sending packets, so server VAD would never see speech
  // end. Add a quiet (~-54 dBFS) white-noise floor to mimic a real mic.
  const noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
  const ch = noise.getChannelData(0);
  for (let i = 0; i < ch.length; i++) ch[i] = (Math.random() * 2 - 1) * 0.002;
  const floor = ctx.createBufferSource();
  floor.buffer = noise;
  floor.loop = true;
  floor.connect(dest);
  floor.start();
  const buffers = {};
  window.__loadClip = async (name, b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    buffers[name] = await ctx.decodeAudioData(bytes.buffer);
    return buffers[name].duration;
  };
  window.__say = async (name, gain = 1) => {
    await ctx.resume();
    const src = ctx.createBufferSource();
    src.buffer = buffers[name];
    const g = ctx.createGain();
    g.gain.value = gain;
    src.connect(g).connect(dest);
    src.start();
    return buffers[name].duration;
  };
  // Test-only noise fixtures (no intelligible words): reversed speech (babble),
  // keyboard-like clicks with a mains hum.
  window.__noise = async (kind) => {
    await ctx.resume();
    let buf;
    if (kind === "reversed") {
      const srcBuf = buffers.babblesrc;
      buf = ctx.createBuffer(1, srcBuf.length, srcBuf.sampleRate);
      const from = srcBuf.getChannelData(0), to = buf.getChannelData(0);
      for (let i = 0; i < from.length; i++) to[i] = from[from.length - 1 - i] * 0.5;
    } else {
      buf = ctx.createBuffer(1, ctx.sampleRate * 5, ctx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = 0.01 * Math.sin((2 * Math.PI * 120 * i) / ctx.sampleRate);
      for (let c = 0; c < 14; c++) {
        const at = Math.floor(Math.random() * (d.length - 400));
        for (let k = 0; k < 240; k++) d[at + k] += 0.27 * Math.exp(-k / 30) * (Math.random() * 2 - 1);
      }
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(dest);
    src.start();
    return buf.duration;
  };
  window.__micStream = dest.stream;
  // Test-only: record data-channel event types/ids (no text) for diagnosis.
  window.__dcEvents = [];
  const origCreate = RTCPeerConnection.prototype.createDataChannel;
  RTCPeerConnection.prototype.createDataChannel = function (...args) {
    const dc = origCreate.apply(this, args);
    const t0 = performance.now();
    dc.addEventListener("message", (e) => {
      try {
        const ev = JSON.parse(e.data);
        if (/delta$/.test(ev.type)) return;
        window.__dcEvents.push(`${Math.round(performance.now() - t0)}:${ev.type}${ev.response_id ? "<" + ev.response_id.slice(-5) + ">" : ""}${ev.item_id ? "[" + ev.item_id.slice(-5) + "]" : ""}${ev.response?.status ? "(" + ev.response.status + ")" : ""}`);
      } catch {
        /* ignore */
      }
    });
    return dc;
  };
  navigator.mediaDevices.getUserMedia = async () => {
    await ctx.resume();
    return dest.stream;
  };
});

const page = await context.newPage();
let snapshot = null;
const bodies = [];
page.on("response", async (res) => {
  if (!res.url().includes("/voice-api/")) return;
  try {
    const text = await res.text();
    bodies.push(text);
    if (res.url().endsWith("/state") && res.ok()) snapshot = JSON.parse(text);
  } catch {
    /* body unavailable */
  }
});

const field = () => snapshot?.application?.fields?.[0];
const audible = async () => (await page.locator(".chip", { hasText: "Assistant audio:" }).innerText()).includes("audible");
const timeline = () => snapshot?.timeline ?? [];
async function waitFor(fn, timeoutMs, intervalMs = 100) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await fn()) return true;
    await page.waitForTimeout(intervalMs);
  }
  return false;
}
async function waitSilentFor(ms, timeoutMs) {
  let since = null;
  return waitFor(async () => {
    if (await audible()) since = null;
    else since ??= Date.now();
    return since !== null && Date.now() - since >= ms;
  }, timeoutMs);
}

let failed = false, paidCall = null;
try {
  await page.goto(APP);
  for (const [n, b64] of Object.entries(clips)) await page.evaluate(([n, b]) => window.__loadClip(n, b), [n, b64]);
  step("page loaded, clips decoded", true);

  paidCall = paid.begin(1.5);
  await page.getByRole("button", { name: "Start conversation" }).click();
  if (!step("WebRTC connected", await waitFor(async () => (await page.locator(".chip", { hasText: "Connection:" }).innerText()).includes("Connected"), 20000))) throw new Error("connect");
  step("sideband open", await waitFor(() => snapshot?.session?.sidebandStatus === "open", 10000));

  if (!step("assistant greeting audible", await waitFor(audible, 25000))) throw new Error("no greeting");
  if (SCENARIO === "greeting-bargein") {
    await page.waitForTimeout(1500);
    await page.evaluate(() => window.__say("bargein"));
    step("greeting cleared by barge-in (model event)", await waitFor(() => timeline().some((e) => e.kind === "model_audio_interrupted"), 10000));
    await page.waitForTimeout(1000);
    const label = await page.locator(".msg.assistant small").first().innerText().catch(() => "");
    step("greeting caption marked interrupted", label.includes("interrupted"), { label });
    await waitSilentFor(1000, 20000);
    await page.getByRole("button", { name: "End conversation" }).click();
    step("session ended", await waitFor(() => snapshot?.session?.status === "ended", 10000));
    throw Object.assign(new Error("scenario complete"), { done: true });
  }
  await page.waitForTimeout(400);
  const earlyCaption = (await page.locator(".msg.assistant").first().innerText().catch(() => "")).split("\n").slice(1).join(" ");
  step("greeting finished", await waitSilentFor(900, 30000));
  await page.waitForTimeout(400);
  const fullCaption = (await page.locator(".msg.assistant").first().innerText().catch(() => "")).split("\n").slice(1).join(" ");
  const firstLabel = (await page.locator(".msg.assistant small").first().innerText().catch(() => ""));
  step("caption did not show full text before audio finished", earlyCaption.length < fullCaption.length && fullCaption.length > 20, { early: earlyCaption.length, full: fullCaption.length });
  step("finished greeting caption labelled spoken", firstLabel.includes("spoken"), { label: firstLabel });

  const responsesSince = (mark) => timeline().filter((e) => e.seq > mark && e.kind === "response_created").length;
  const lastSeq = () => Math.max(0, ...timeline().map((e) => e.seq));

  if (SCENARIO === "silence") {
    const mark = lastSeq();
    await page.waitForTimeout(20000);
    step("20 s of silence: no assistant response", responsesSince(mark) === 0, { responses: responsesSince(mark), turns: (snapshot?.inputTurns ?? []).map((t) => `${t.decision}:${t.reason}`) });
    step("silence: no proposal", field()?.status === "unanswered");
    await page.getByRole("button", { name: "End conversation" }).click();
    step("session ended", await waitFor(() => snapshot?.session?.status === "ended", 10000));
    throw Object.assign(new Error("scenario complete"), { done: true });
  }

  if (SCENARIO === "noise") {
    const mark = lastSeq();
    for (const kind of ["reversed", "clicks"]) {
      await page.evaluate((k) => window.__noise(k), kind);
      await page.waitForTimeout(8000);
    }
    await page.evaluate(() => window.__say("toddler", 0.6));
    await page.waitForTimeout(9000);
    // Judge only after every committed turn has a gate decision.
    step("all noise turns decided", await waitFor(() => (snapshot?.inputTurns ?? []).every((t) => t.decision !== "pending"), 10000));
    await page.waitForTimeout(3000); // let any reply to a non-rejected turn start
    const turns = (snapshot?.inputTurns ?? []).map((t) => `${t.decision}:${t.reason}:${t.minTokenProb}`);
    const nonRejected = (snapshot?.inputTurns ?? []).filter((t) => t.decision !== "rejected").length;
    step("noise-only input (reversed babble, clicks+hum, toddler babble): no state change", field()?.status === "unanswered", { turns });
    step("noise-only input: no assistant response to rejected turns", responsesSince(mark) === nonRejected, { responses: responsesSince(mark), nonRejectedTurns: nonRejected, turns });
    step("rejected noise items removed from the model context", (snapshot?.inputTurns ?? []).filter((t) => t.decision !== "accepted").every((t) => t.itemState === "deleted" || t.itemState === "delete_requested"));
    const noiseCaptions = await page.locator(".msg.user").count();
    step("ignored noise not shown as the applicant's words", noiseCaptions === (snapshot?.inputTurns ?? []).filter((t) => t.decision === "accepted" || t.decision === "pending").length, { userCaptionsShown: noiseCaptions });
    await waitSilentFor(1000, 20000);
    // Valid speech after rejected noise still works.
    await page.evaluate(() => window.__say("name"));
    step("valid name after noise is proposed", await waitFor(() => field()?.status === "proposed", 25000), { value: field()?.proposed?.value });
    await waitSilentFor(1000, 30000);
    await page.getByRole("button", { name: "End conversation" }).click();
    step("session ended", await waitFor(() => snapshot?.session?.status === "ended", 10000));
    throw Object.assign(new Error("scenario complete"), { done: true });
  }

  if (SCENARIO === "intro") {
    for (const clip of ["intro", "ready"]) {
      const mark = lastSeq();
      await page.evaluate((c) => window.__say(c), clip);
      step(`"${clip}" got a reply`, await waitFor(() => responsesSince(mark) > 0, 20000));
      await waitFor(audible, 10000);
      await waitSilentFor(1200, 30000);
      const proposals = (snapshot?.executionEvents ?? []).filter((e) => e.toolName === "propose_answers");
      step(`"${clip}" produced no name proposal`, field()?.status === "unanswered", { value: field()?.proposed?.value ?? null, proposeAttempts: proposals.map((e) => `${e.outcome}:${e.code}:${e.evidence}`) });
    }
  }

  await page.evaluate(() => window.__say("name"));
  if (!step("propose_answers created a proposal", await waitFor(() => field()?.status === "proposed", 25000), { value: field()?.proposed?.value })) throw new Error("no proposal");
  step("proposal not auto-confirmed", field()?.confirmed === null);

  if (SCENARIO === "negative") {
    if (!step("read-back delivered", await waitFor(() => field()?.proposed?.presentation === "delivered", 25000))) throw new Error("no read-back");
    await waitSilentFor(800, 20000);
    await page.evaluate(() => window.__say("no"));
    await page.waitForTimeout(12000);
    const rejected = (snapshot?.executionEvents ?? []).filter((e) => e.toolName === "confirm_answers").map((e) => e.code ?? e.outcome);
    step("spoken 'no' did not confirm", field()?.status !== "confirmed", { status: field()?.status, confirmAttempts: rejected });
    await waitSilentFor(800, 30000);
    if (field()?.status === "proposed") {
      await page.getByRole("button", { name: /on screen/ }).click();
      step("on-screen Confirm confirmed the displayed value", await waitFor(() => field()?.status === "confirmed", 10000), { value: field()?.confirmed?.value });
      step("screen confirmation recorded with ui_click evidence", (snapshot?.executionEvents ?? []).some((e) => e.evidence === "ui_click:affirmative:ui_click"));
    }
    await waitSilentFor(1000, 20000);
    await page.getByRole("button", { name: "End conversation" }).click();
    step("session ended", await waitFor(() => snapshot?.session?.status === "ended", 10000));
    throw Object.assign(new Error("scenario complete"), { done: true });
  }

  // Barge in during the read-back.
  if (!step("read-back audible", await waitFor(audible, 15000))) throw new Error("no read-back");
  await page.waitForTimeout(700);
  await page.evaluate(() => window.__say("bargein"));
  step("assistant audio cleared by barge-in (model event)", await waitFor(() => timeline().some((e) => e.kind === "model_audio_interrupted"), 10000));
  step("read-back fenced as interrupted", await waitFor(() => field()?.proposed?.presentation === "interrupted", 10000));
  step("still not confirmed after interruption", field()?.status === "proposed");
  step("interrupted assistant caption marked in UI", (await page.locator(".msg.assistant.interrupted").count()) > 0);

  // Let the assistant respond, then ask it to repeat the read-back.
  await waitFor(audible, 12000);
  await waitSilentFor(1200, 30000);
  // Require a NEW read-back delivered after the "go ahead" request (an earlier
  // reply may already have re-read the value).
  const mark = Math.max(0, ...timeline().map((e) => e.seq));
  await page.evaluate(() => window.__say("goahead"));
  const committedAfter = await waitFor(() => timeline().some((e) => e.seq > mark && e.kind === "user_turn_committed"), 15000);
  const newReadBack = await waitFor(() => timeline().some((e) => e.seq > mark && e.kind === "readback_delivered"), 35000);
  if (!step("re-asked read-back delivered after the request", committedAfter && newReadBack && field()?.proposed?.presentation === "delivered")) throw new Error("no re-ask");
  await waitSilentFor(800, 20000);

  await page.evaluate(() => window.__say("yes"));
  step("explicit yes confirmed the proposal", await waitFor(() => field()?.status === "confirmed", 25000), { value: field()?.confirmed?.value });
  step("confirmation used the user's transcript as evidence", (snapshot?.executionEvents ?? []).some((e) => e.toolName === "confirm_answers" && e.outcome === "executed" && String(e.evidence).startsWith("utterances:affirmative")));
  await waitSilentFor(1000, 20000);

  await page.getByRole("button", { name: "End conversation" }).click();
  step("session ended", await waitFor(() => snapshot?.session?.status === "ended", 10000));
  step("call ended server-side (hangup, or already ended by peer close)", await waitFor(() => timeline().some((e) => e.kind === "call_hangup" || e.kind === "call_already_ended"), 15000));
  paid.settle(paidCall, callEnded(snapshot)); // Aborted before this line: the reservation stays.
  step("fake mic tracks stopped", await page.evaluate(() => window.__micStream.getTracks().every((t) => t.readyState === "ended")));
} catch (err) {
  if (!err.done) {
    failed = true;
    step(`aborted: ${err.message}`, false);
  }
} finally {
  const html = await page.content().catch(() => "");
  step("API key absent from all browser-received responses and DOM", KEY.length > 0 && !bodies.some((b) => b.includes(KEY)) && !html.includes(KEY));
  const report = {
    method: "Chrome headless + test-only fake mic playing synthetic TTS clips; real WebRTC to OpenAI Realtime",
    chrome: browser.version(),
    at: new Date().toISOString(),
    session: snapshot?.session ?? null,
    inputTurns: snapshot?.inputTurns ?? [],
    finalField: field() ?? null,
    scenario: SCENARIO,
    executionEvents: (snapshot?.executionEvents ?? []).map(({ toolName, outcome, code, evidence, turnId, versionBefore, versionAfter, durationMs }) => ({ toolName, outcome, code, evidence, turnId, versionBefore, versionAfter, durationMs })),
    timelineKinds: timeline().map((e) => `${e.atMs}:${e.kind}${e.responseId ? `<${e.responseId.slice(-5)}>` : ""}${e.status ? `(${e.status}${e.reason ? "/" + e.reason : ""})` : ""}${e.items ? `{${e.items}}` : ""}${e.code ? `[${e.code}]` : ""}`),
    transcriptRoles: await page.locator(".msg small").allInnerTexts().catch(() => []),
    // Synthetic audio only; .smoke/ is git-ignored. Developer view shows ignored candidates too.
    userCaptionsDeveloperView: await (async () => {
      await page.getByRole("checkbox").check().catch(() => undefined);
      await page.waitForTimeout(300);
      return page.locator(".msg.user").allInnerTexts().catch(() => []);
    })(),
    dataChannelEvents: await page.evaluate(() => window.__dcEvents ?? []).catch(() => []),
    clientMetrics: snapshot?.clientMetrics ?? [],
    serverAudioStartMs: timeline().filter((e) => e.kind === "model_audio_started" && e.sinceSpeechStoppedMs !== undefined).map((e) => e.sinceSpeechStoppedMs),
    steps: log,
  };
  await mkdir(".smoke", { recursive: true });
  await writeFile(`.smoke/voice-smoke-report${SCENARIO === "main" ? "" : "-" + SCENARIO}.json`, JSON.stringify(report, null, 2));
  console.log(`input turns: ${JSON.stringify((snapshot?.inputTurns ?? []).map((t) => `${t.turnId}:${t.decision}:${t.reason}:p${t.minTokenProb}:${t.speechMs}ms:${t.itemState}`))}`);
  await browser.close();
  const fails = log.filter((s) => !s.ok).length;
  console.log(`\n${fails === 0 && !failed ? "SMOKE PASSED" : `SMOKE FAILED (${fails} failing steps)`} — report: .smoke/voice-smoke-report.json`);
  process.exitCode = fails === 0 && !failed ? 0 : 1;
}

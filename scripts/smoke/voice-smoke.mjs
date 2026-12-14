// End-to-end browser voice smoke test (real Chrome, real WebRTC, real OpenAI
// Realtime audio). The microphone is replaced by a test-only getUserMedia
// override that plays SYNTHETIC TTS clips (fictional text) on cue. This is
// machine speech, not a human; results are reported as such.
// Prereqs: npm run dev:mastra, npm run dev:web, node --env-file=.env scripts/smoke/generate-clips.mjs,
//          node --env-file=.env scripts/smoke/generate-noise-clips.mjs
// Usage:   node --env-file=.env scripts/smoke/voice-smoke.mjs [chromePath] [--scenario=main|negative|greeting-bargein|noise|letsstart|noise-bargein|ptt]
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { chromium } from "playwright-core";

const SCENARIO = (process.argv.find((a) => a.startsWith("--scenario=")) ?? "--scenario=main").split("=")[1];
const CHROME = process.argv.slice(2).find((a) => !a.startsWith("--")) ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
const APP = "http://localhost:3000/";
const KEY = process.env.OPENAI_API_KEY ?? "";
const clips = Object.fromEntries(
  await Promise.all(
    ["name", "bargein", "goahead", "yes", "no", "babble", "babble2", "bgconvo", "bgyes", "noise", "letsstart", "tvname"].map(async (n) => [
      n,
      (await readFile(`.smoke/clips/${n}.wav`)).toString("base64"),
    ]),
  ),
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
  window.__say = async (name) => {
    await ctx.resume();
    const src = ctx.createBufferSource();
    src.buffer = buffers[name];
    src.connect(dest);
    src.start();
    return buffers[name].duration;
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
const after = (mark, kind) => timeline().filter((e) => e.seq > mark && e.kind === kind);
const markNow = () => Math.max(0, ...timeline().map((e) => e.seq));
const inputTurns = () => snapshot?.inputTurns ?? [];
async function holdToTalk(clip, extraMs = 600) {
  const btn = page.getByRole("button", { name: /Hold to talk/ });
  await btn.hover();
  await page.mouse.down();
  await waitFor(async () => (await page.locator("button.ptt").innerText()).includes("Talking"), 5000, 20);
  const dur = await page.evaluate((c) => window.__say(c), clip);
  await page.waitForTimeout(Math.round(dur * 1000) + extraMs);
  await page.mouse.up();
}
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

let failed = false;
try {
  await page.goto(APP);
  for (const [n, b64] of Object.entries(clips)) await page.evaluate(([n, b]) => window.__loadClip(n, b), [n, b64]);
  step("page loaded, clips decoded", true);

  if (SCENARIO === "ptt") await page.getByLabel(/Push-to-talk/).check();
  await page.getByRole("button", { name: "Start conversation" }).click();
  if (!step("WebRTC connected", await waitFor(async () => (await page.locator(".chip", { hasText: "Connection:" }).innerText()).includes("Connected"), 20000))) throw new Error("connect");
  step("sideband open", await waitFor(() => snapshot?.session?.sidebandStatus === "open", 10000));

  if (!step("assistant greeting audible", await waitFor(audible, 25000))) throw new Error("no greeting");
  if (SCENARIO === "noise-bargein") {
    // Background babble starts while the assistant is greeting: the assistant
    // is cut off (immediate barge-in), the babble is rejected, and the
    // assistant resumes. No user turn is answered.
    await page.waitForTimeout(1500);
    const mark = markNow();
    await page.evaluate(() => window.__say("babble"));
    step("assistant cut off by speech start (controlled barge-in)", await waitFor(() => after(mark, "barge_in").length > 0, 10000));
    step("assistant audio cleared via sideband output_audio_buffer.clear", await waitFor(() => after(mark, "model_audio_interrupted").length > 0, 10000));
    step("babble rejected by the input gate", await waitFor(() => after(mark, "turn_rejected").length > 0, 15000), { reasons: after(mark, "turn_rejected").map((e) => e.reason) });
    step("rejected item deleted from model context", await waitFor(() => after(mark, "user_item_deleted").length > 0, 10000));
    step("assistant resumed (one response, reason resume)", await waitFor(() => after(mark, "response_requested").some((e) => e.reason === "resume"), 15000), { requested: after(mark, "response_requested").map((e) => e.reason) });
    step("no user turn was answered", !after(mark, "response_requested").some((e) => e.reason === "turn"));
    step("assistant audible again", await waitFor(audible, 15000));
    step("truncation event observed after manual clear", after(0, "assistant_audio_truncated").length > 0, { truncated: after(0, "assistant_audio_truncated").length });
    await waitSilentFor(1000, 30000);
    await page.getByRole("button", { name: "End conversation" }).click();
    step("session ended", await waitFor(() => snapshot?.session?.status === "ended", 10000));
    throw Object.assign(new Error("scenario complete"), { done: true });
  }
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

  if (SCENARIO === "noise") {
    // Phase 1: unintelligible background sounds before the user speaks. None
    // may start a conversation turn or change state.
    const playAll = async (clips) => {
      for (const clip of clips) {
        await waitSilentFor(600, 30000);
        const dur = await page.evaluate((c) => window.__say(c), clip);
        await page.waitForTimeout(Math.round(dur * 1000) + 2500);
      }
      await page.waitForTimeout(2500);
    };
    const m1 = markNow();
    await playAll(["babble", "noise", "babble2"]);
    const p1 = { committed: after(m1, "user_turn_committed").length, rejected: after(m1, "turn_rejected").map((e) => e.reason), accepted: after(m1, "turn_accepted").length, requested: after(m1, "response_requested").map((e) => e.reason) };
    step("unintelligible background audio started no conversation turn", !p1.requested.includes("turn") && p1.accepted === 0, p1);
    step("no application mutation from unintelligible audio", field()?.status === "unanswered" && (snapshot?.application?.version ?? -1) === 0);
    step("ignored audio labelled in captions", (await page.locator(".msg.ignored").count()) >= p1.rejected.length && p1.rejected.length > 0, { ignoredCaptions: await page.locator(".msg.ignored").count() });
    // Phase 2: the user speaks (sets the level reference), then clear but
    // quieter background speech (TV / another person): distance heuristic.
    await waitSilentFor(600, 30000);
    const m2 = markNow();
    await page.evaluate(() => window.__say("letsstart"));
    step("user's 'Let's start' accepted", await waitFor(() => after(m2, "turn_accepted").length > 0, 15000));
    await waitFor(audible, 15000);
    const m3 = markNow();
    await playAll(["bgyes", "tvname", "bgconvo"]);
    const p2 = { committed: after(m3, "user_turn_committed").length, rejected: after(m3, "turn_rejected").map((e) => e.reason), accepted: after(m3, "turn_accepted").length, requested: after(m3, "response_requested").map((e) => e.reason), levels: inputTurns().map((t) => t.levelDb) };
    step("quieter background speech after the user spoke was not answered", p2.accepted === 0 && !p2.requested.includes("turn"), p2);
    step("no name proposed from background speech or 'Let's start'", field()?.status === "unanswered", { status: field()?.status, value: field()?.proposed?.value });
    await waitSilentFor(800, 30000);
  }
  if (SCENARIO === "letsstart") {
    const mark = markNow();
    await page.evaluate(() => window.__say("letsstart"));
    step("'Let's start' accepted and answered", await waitFor(() => after(mark, "turn_accepted").length > 0 && after(mark, "response_requested").length > 0, 15000));
    await waitFor(audible, 15000);
    await waitSilentFor(1000, 30000);
    const proposeEvents = (snapshot?.executionEvents ?? []).filter((e) => e.toolName === "propose_answers");
    step("no name proposed from 'Let's start'", field()?.status === "unanswered", { proposeAttempts: proposeEvents.map((e) => e.code ?? e.outcome), status: field()?.status });
  }

  if (SCENARIO === "ptt") {
    step("mic track disabled until held", await page.evaluate(() => window.__micStream.getAudioTracks().every((t) => !t.enabled)));
    const mark = markNow();
    // Background babble while nobody holds the button: nothing is committed.
    const d = await page.evaluate(() => window.__say("babble"));
    await page.waitForTimeout(Math.round(d * 1000) + 2500);
    step("unheld background audio is never committed", after(mark, "user_turn_committed").length === 0 && after(mark, "user_speech_started").length === 0);
    await holdToTalk("name");
    step("held speech committed on release", await waitFor(() => after(mark, "ptt_stop").length > 0 && after(mark, "user_turn_committed").length > 0, 10000));
    if (!step("propose_answers created a proposal (push-to-talk)", await waitFor(() => field()?.status === "proposed", 25000), { value: field()?.proposed?.value })) throw new Error("no proposal");
    // Barge in deliberately during the read-back by pressing the button.
    if (step("read-back audible", await waitFor(audible, 15000))) {
      await page.waitForTimeout(700);
      const m2 = markNow();
      await holdToTalk("bargein");
      step("press cut the assistant off", after(m2, "barge_in").some((e) => e.reason === "ptt_press"));
      step("read-back fenced as interrupted (press)", await waitFor(() => field()?.proposed?.presentation === "interrupted", 10000));
    }
    await waitFor(audible, 12000);
    await waitSilentFor(1200, 30000);
    const m3 = markNow();
    await holdToTalk("goahead");
    const reread = await waitFor(() => after(m3, "readback_delivered").length > 0, 35000);
    if (!step("re-asked read-back delivered (push-to-talk)", reread)) throw new Error("no re-read");
    await waitSilentFor(800, 20000);
    // A very short press with no speech: rejected, no response.
    const m4 = markNow();
    await page.getByRole("button", { name: /Hold to talk/ }).hover();
    await page.mouse.down();
    await page.waitForTimeout(60);
    await page.mouse.up();
    await page.waitForTimeout(2500);
    step("empty press gets no response", !after(m4, "response_requested").some((e) => e.reason === "turn"), { rejected: after(m4, "turn_rejected").map((e) => e.reason), errors: after(m4, "provider_error").map((e) => e.code) });
    await holdToTalk("yes");
    step("explicit yes confirmed the proposal (push-to-talk)", await waitFor(() => field()?.status === "confirmed", 25000), { value: field()?.confirmed?.value });
    await waitSilentFor(1000, 20000);
    await page.getByRole("button", { name: "End conversation" }).click();
    step("session ended", await waitFor(() => snapshot?.session?.status === "ended", 10000));
    throw Object.assign(new Error("scenario complete"), { done: true });
  }

  await page.evaluate(() => window.__say("name"));
  if (!step("propose_answers created a proposal", await waitFor(() => field()?.status === "proposed", 25000), { value: field()?.proposed?.value })) throw new Error("no proposal");
  step("proposal not auto-confirmed", field()?.confirmed === null);
  step("proposal grounded in the user's words", (snapshot?.executionEvents ?? []).some((e) => e.toolName === "propose_answers" && e.outcome === "executed" && e.evidence === "utterances:affirmative:value_in_user_words"));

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
    finalField: field() ?? null,
    scenario: SCENARIO,
    executionEvents: (snapshot?.executionEvents ?? []).map(({ toolName, outcome, code, evidence, turnId, versionBefore, versionAfter, durationMs }) => ({ toolName, outcome, code, evidence, turnId, versionBefore, versionAfter, durationMs })),
    timelineKinds: timeline().map((e) => `${e.atMs}:${e.kind}${e.responseId ? `<${e.responseId.slice(-5)}>` : ""}${e.status ? `(${e.status}${e.reason ? "/" + e.reason : ""})` : e.reason ? `(${e.reason})` : ""}${e.items ? `{${e.items}}` : ""}${e.code ? `[${e.code}]` : ""}`),
    inputTurns: inputTurns(),
    micSettings: await page.locator(".kv", { hasText: "Mic (browser-reported)" }).innerText().catch(() => null),
    transcriptRoles: await page.locator(".msg small").allInnerTexts().catch(() => []),
    dataChannelEvents: await page.evaluate(() => window.__dcEvents ?? []).catch(() => []),
    clientMetrics: snapshot?.clientMetrics ?? [],
    serverAudioStartMs: timeline().filter((e) => e.kind === "model_audio_started" && e.sinceSpeechStoppedMs !== undefined).map((e) => e.sinceSpeechStoppedMs),
    steps: log,
  };
  await mkdir(".smoke", { recursive: true });
  await writeFile(`.smoke/voice-smoke-report${SCENARIO === "main" ? "" : "-" + SCENARIO}.json`, JSON.stringify(report, null, 2));
  await browser.close();
  const fails = log.filter((s) => !s.ok).length;
  console.log(`\n${fails === 0 && !failed ? "SMOKE PASSED" : `SMOKE FAILED (${fails} failing steps)`} — report: .smoke/voice-smoke-report.json`);
  process.exitCode = fails === 0 && !failed ? 0 : 1;
}

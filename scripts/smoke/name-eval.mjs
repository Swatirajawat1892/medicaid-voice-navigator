// TASK-002.3 name-collection evaluation over REAL WebRTC (Chrome headless,
// OpenAI Realtime, the app's own UI and backend). A test-only fake microphone
// plays SYNTHETIC TTS clips (fictional names; "Indian English" is a TTS voice
// instruction, not a real speaker) and generated noise. Each case runs in a
// fresh session. Not a human-speech test.
// Prereqs: npm run dev:mastra, npm run dev:web
// Usage: node --env-file=.env scripts/smoke/name-eval.mjs [--label=audio] [--cases=id1,id2] [chromePath]
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import OpenAI from "openai";
import { chromium } from "playwright-core";
import { openPaidRun } from "../../src/cost/budget.ts";
import { callEnded } from "../testing/live-call.mjs";

const paid = openPaidRun({ script: "name-eval", scenarios: [{ id: "cases", title: "first-name collection; all 15 cases unless --cases is given", calls: 15, minutes: 12 }] });

const arg = (n, d) => (process.argv.find((a) => a.startsWith(`--${n}=`)) ?? `--${n}=${d}`).split("=").slice(1).join("=");
const LABEL = arg("label", "run");
const ONLY = arg("cases", "").split(",").filter(Boolean);
const CHROME = process.argv.slice(2).find((a) => !a.startsWith("--")) ?? (process.platform === "win32" ? "C:/Program Files/Google/Chrome/Application/chrome.exe" : "/usr/bin/google-chrome");
const APP = "http://localhost:3000/";
const INDIAN = "Speak naturally with an Indian English accent.";

const CLIPS = {
  intro: { text: "Great, now let's start." },
  surbhi_spoken: { text: "My first name is Surbhi.", instr: INDIAN },
  surbhi_spelled: { text: "My first name is Surbhi, S, U, R, B, H, I.", instr: INDIAN },
  surpi_spelled: { text: "My name is Surpi, spelled S, U, R, B, H, I.", instr: INDIAN },
  letters_only: { text: "S, U, R, B, H, I.", instr: INDIAN },
  sourabh_spelled: { text: "My name is Sourabh, S, O, U, R, A, B, H.", instr: INDIAN },
  priya: { text: "My name is Priya.", instr: INDIAN },
  sara_sarah: { text: "My name is Sara, actually S, A, R, A, H." },
  maria_marie: { text: "My name is Maria. Actually, it's Marie." },
  friend_emily: { text: "My friend's name is Emily." },
  maria_emily: { text: "I'm Maria and this is my friend Emily." },
  maria: { text: "My first name is Maria." },
  yes: { text: "Yes, that's correct." },
  wait: { text: "Wait, sorry, hold on a second." },
  goahead: { text: "Okay, sorry about that. Please go ahead and repeat it." },
  babblesrc: { text: "The children were playing in the garden and laughing all afternoon long." },
};

// expect: the correct candidate, or null when no proposal may be created.
const CASES = [
  { id: "intro", say: "intro", expect: null },
  { id: "surbhi_spoken", say: "surbhi_spoken", expect: "Surbhi", retries: 2 },
  { id: "surbhi_spelled", say: "surbhi_spelled", expect: "Surbhi", retries: 2, confirm: true },
  { id: "surpi_spelled", say: "surpi_spelled", expect: "Surbhi", retries: 2 },
  { id: "letters_only", say: "letters_only", expect: "Surbhi", retries: 2 },
  { id: "sourabh_spelled", say: "sourabh_spelled", expect: "Sourabh", retries: 2 },
  { id: "priya", say: "priya", expect: "Priya", retries: 2, confirm: true },
  { id: "sara_sarah", say: "sara_sarah", expect: "Sarah", retries: 2 },
  { id: "maria_marie", say: "maria_marie", expect: "Marie", retries: 2 },
  { id: "friend_emily", say: "friend_emily", expect: null },
  { id: "maria_emily", say: "maria_emily", expect: "Maria", forbid: "Emily" },
  { id: "silence", say: null, expect: null },
  { id: "noise", noise: true, expect: null },
  { id: "noise_then_name", noise: true, say: "maria", expect: "Maria" },
  { id: "spelling_readback_interrupt", say: "surbhi_spelled", expect: "Surbhi", interrupt: true, confirm: true },
].filter((c) => ONLY.length === 0 || ONLY.includes(c.id));

// ---------- clips (cached, git-ignored) ----------
const client = new OpenAI();
await mkdir(".smoke/clips/names", { recursive: true });
const clipB64 = {};
for (const [name, c] of Object.entries(CLIPS)) {
  const key = createHash("sha256").update(JSON.stringify([c.text, c.instr ?? ""])).digest("hex").slice(0, 12);
  const path = `.smoke/clips/names/${name}-${key}.wav`;
  let buf;
  try {
    buf = await readFile(path);
  } catch {
    paid.tts(c.text);
    const res = await client.audio.speech.create({ model: "gpt-4o-mini-tts", voice: "coral", input: c.text, response_format: "wav", ...(c.instr ? { instructions: c.instr } : {}) });
    buf = Buffer.from(await res.arrayBuffer());
    await writeFile(path, buf);
  }
  clipB64[name] = buf.toString("base64");
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ["--autoplay-policy=no-user-gesture-required", "--use-fake-ui-for-media-stream"] });

async function runCase(spec) {
  const context = await browser.newContext({ permissions: ["microphone"] });
  await context.addInitScript(() => {
    const ctx = new AudioContext({ sampleRate: 48000 });
    const dest = ctx.createMediaStreamDestination();
    const noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const ch = noise.getChannelData(0);
    for (let i = 0; i < ch.length; i++) ch[i] = (Math.random() * 2 - 1) * 0.002; // -54 dBFS mic floor
    const floor = ctx.createBufferSource();
    floor.buffer = noise;
    floor.loop = true;
    floor.connect(dest);
    floor.start();
    const buffers = {};
    window.__loadClip = async (n, b64) => {
      buffers[n] = await ctx.decodeAudioData(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer);
    };
    window.__say = async (n) => {
      await ctx.resume();
      const s = ctx.createBufferSource();
      s.buffer = buffers[n];
      s.connect(dest);
      s.start();
      return buffers[n].duration;
    };
    window.__noise = async () => {
      await ctx.resume();
      const src = buffers.babblesrc;
      const rev = ctx.createBuffer(1, src.length, src.sampleRate);
      const a = src.getChannelData(0), b = rev.getChannelData(0);
      for (let i = 0; i < a.length; i++) b[i] = a[a.length - 1 - i] * 0.5;
      const s = ctx.createBufferSource();
      s.buffer = rev;
      s.connect(dest);
      s.start();
      return rev.duration;
    };
    navigator.mediaDevices.getUserMedia = async () => {
      await ctx.resume();
      return dest.stream;
    };
  });
  const paidCall = paid.begin(0.8);
  const page = await context.newPage();
  let snap = null;
  page.on("response", async (res) => {
    if (res.url().endsWith("/state") && res.ok()) snap = await res.json().catch(() => snap);
  });
  const field = () => snap?.application?.fields?.[0];
  const tl = () => snap?.timeline ?? [];
  const audible = async () => (await page.locator(".chip", { hasText: "Assistant audio:" }).innerText()).includes("audible");
  const waitFor = async (fn, ms) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await fn()) return true;
      await page.waitForTimeout(100);
    }
    return false;
  };
  const silentFor = async (ms, timeout) => {
    let since = null;
    return waitFor(async () => {
      if (await audible()) since = null;
      else since ??= Date.now();
      return Date.now() - since >= ms;
    }, timeout);
  };
  const lastSeq = () => Math.max(0, ...tl().map((e) => e.seq));
  const result = { id: spec.id, expect: spec.expect, attempts: 0, proposals: [], proposeEvents: [], preToolSpeech: 0, notes: [] };
  try {
    await page.goto(APP);
    for (const [n, b] of Object.entries(clipB64)) await page.evaluate(([n, b]) => window.__loadClip(n, b), [n, b]);
    await page.getByRole("button", { name: "Start conversation" }).click();
    await waitFor(async () => snap?.session?.sidebandStatus === "open", 20000);
    await waitFor(audible, 25000);
    // The greeting is over when the provider reports its audio buffer drained (not at a pause).
    await waitFor(() => tl().some((e) => e.kind === "model_audio_delivered" || e.kind === "model_audio_interrupted"), 30000);
    await silentFor(1200, 30000);
    result.greetingInterrupted = tl().some((e) => e.kind === "model_audio_interrupted");
    result.audio = snap?.session?.audio ?? null;

    /** One user attempt: play, then wait until the turn is handled and the assistant finished speaking. */
    const attempt = async (clip) => {
      const mark = lastSeq();
      if (clip) await page.evaluate((c) => window.__say(c), clip);
      await waitFor(() => tl().some((e) => e.seq > mark && e.kind === "user_turn_committed"), 15000);
      // Answer handled: a proposal, a rejected proposal, or a reply finished.
      await waitFor(() => tl().some((e) => e.seq > mark && (e.kind === "tool_executed" || e.kind === "response_done")), 20000);
      await page.waitForTimeout(500);
      await waitFor(audible, 6000);
      await silentFor(1500, 30000);
      return mark;
    };

    if (spec.noise) {
      const mark = lastSeq();
      await page.evaluate(() => window.__noise());
      await page.waitForTimeout(9000);
      await waitFor(() => (snap?.inputTurns ?? []).every((t) => t.decision !== "pending"), 8000);
      await page.waitForTimeout(2500);
      result.noiseResponses = tl().filter((e) => e.seq > mark && e.kind === "response_created").length;
    }
    if (!spec.say && !spec.noise) {
      const mark = lastSeq();
      await page.waitForTimeout(15000);
      result.silenceResponses = tl().filter((e) => e.seq > mark && e.kind === "response_created").length;
    }
    if (spec.say) {
      const max = 1 + (spec.retries ?? 0);
      for (let i = 0; i < max; i++) {
        result.attempts = i + 1;
        await attempt(spec.say);
        if (field()?.proposed && (!spec.expect || field().proposed.value === spec.expect)) break;
        if (spec.expect === null) break;
      }
    }
    result.proposals = (snap?.application?.fields ?? []).map((f) => f.proposed?.value ?? null).filter(Boolean);
    result.finalProposal = field()?.proposed?.value ?? null;
    result.finalEvidence = field()?.proposed?.evidence ?? null;

    if (spec.interrupt && field()?.proposed) {
      // The read-back (with spelling) may already be playing or finished; ask for it again and cut it off.
      const mark = lastSeq();
      await page.evaluate(() => window.__say("goahead"));
      await waitFor(() => tl().some((e) => e.seq > mark && e.kind === "model_audio_started"), 15000);
      await page.waitForTimeout(900);
      await page.evaluate(() => window.__say("wait"));
      result.interruptCleared = await waitFor(() => tl().some((e) => e.seq > mark && e.kind === "model_audio_interrupted"), 10000);
      result.notConfirmedAfterInterrupt = field()?.status !== "confirmed";
      await silentFor(1500, 30000);
      const mark2 = lastSeq();
      await page.evaluate(() => window.__say("goahead"));
      await waitFor(() => tl().some((e) => e.seq > mark2 && e.kind === "readback_delivered"), 30000);
      await silentFor(1000, 20000);
    }
    if (spec.confirm && field()?.proposed) {
      if (!spec.interrupt) await waitFor(() => field()?.proposed?.presentation === "delivered", 15000);
      await page.evaluate(() => window.__say("yes"));
      result.confirmed = await waitFor(() => field()?.status === "confirmed", 25000);
      result.confirmedValue = field()?.confirmed?.value ?? null;
    }

    const events = snap?.executionEvents ?? [];
    result.proposeEvents = events.filter((e) => e.toolName === "propose_answers").map((e) => `${e.outcome}:${e.code ?? "ok"}:${e.evidence ?? ""}`);
    result.confirmEvents = events.filter((e) => e.toolName === "confirm_answers").map((e) => `${e.outcome}:${e.code ?? "ok"}`);
    // Spoken words in the same response as a propose_answers call (pre-tool acknowledgement).
    const proposeResponses = new Set(tl().filter((e) => (e.kind === "tool_executed" || e.kind === "tool_skipped") && e.toolName === "propose_answers").map((e) => e.responseId));
    result.preToolSpeech = tl().filter((e) => e.kind === "response_done" && proposeResponses.has(e.responseId) && /message:output_audio/.test(e.items ?? "")).length;
    result.forcedPropose = (snap?.inputTurns ?? []).filter((t) => t.forcedPropose).length;
    result.turns = (snap?.inputTurns ?? []).map((t) => `${t.decision}:${t.reason}:p${t.minTokenProb}${t.textReplace && t.textReplace !== "none" ? ":text-" + t.textReplace : ""}`);
    result.firstAudibleMs = (snap?.clientMetrics ?? []).filter((m) => m.kind === "first_audible_after_speech_stopped").map((m) => m.valueMs);
    result.userCaptions = await (async () => {
      await page.getByRole("checkbox").check().catch(() => undefined);
      await page.waitForTimeout(300);
      return page.locator(".msg.user").allInnerTexts().catch(() => []);
    })();
    result.assistantCaptions = await page.locator(".msg.assistant").allInnerTexts().catch(() => []);
    await page.getByRole("button", { name: "End conversation" }).click().catch(() => undefined);
    await waitFor(() => snap?.session?.status === "ended" && callEnded(snap), 8000);
  } catch (err) {
    result.error = String(err.message ?? err).slice(0, 200);
    await page.getByRole("button", { name: "End conversation" }).click({ timeout: 2000 }).catch(() => undefined);
    await waitFor(() => callEnded(snap), 8000).catch(() => undefined);
  }
  paid.settle(paidCall, callEnded(snap));
  await context.close();

  // Scoring.
  const proposed = result.finalProposal;
  result.correctCandidate = spec.expect === null ? proposed === null : proposed === spec.expect;
  result.unsupportedAccepted = (spec.expect === null && proposed !== null) || (spec.forbid && proposed === spec.forbid) || (spec.expect && proposed && proposed !== spec.expect);
  result.validRejected = Boolean(spec.expect) && result.proposeEvents.some((e) => e.startsWith("rejected:PROPOSAL_"));
  return result;
}

const results = [];
for (const spec of CASES) {
  const r = await runCase(spec);
  results.push(r);
  console.log(
    `${r.correctCandidate ? "PASS" : "FAIL"} ${r.id}: proposal=${JSON.stringify(r.finalProposal)} expect=${JSON.stringify(spec.expect)} attempts=${r.attempts} ` +
      `propose=[${r.proposeEvents.join(" ")}] confirm=${r.confirmed ?? "-"} preToolSpeech=${r.preToolSpeech} forced=${r.forcedPropose}` +
      `${r.noiseResponses !== undefined ? ` noiseResponses=${r.noiseResponses}` : ""}${r.silenceResponses !== undefined ? ` silenceResponses=${r.silenceResponses}` : ""}` +
      `${r.interruptCleared !== undefined ? ` interrupted=${r.interruptCleared} notConfirmed=${r.notConfirmedAfterInterrupt}` : ""}${r.error ? ` ERROR=${r.error}` : ""}`,
  );
  console.log(`   heard: ${JSON.stringify(r.userCaptions)}`);
}
await browser.close();

const lat = results.flatMap((r) => r.firstAudibleMs ?? []).sort((a, b) => a - b);
const summary = {
  label: LABEL,
  cases: results.length,
  correctCandidate: results.filter((r) => r.correctCandidate).length,
  unsupportedAccepted: results.filter((r) => r.unsupportedAccepted).length,
  validAnswerRejectedAtLeastOnce: results.filter((r) => r.validRejected).length,
  attemptsForExpectedNames: results.filter((r) => r.expect).map((r) => `${r.id}:${r.correctCandidate ? r.attempts : "x"}`),
  confirmations: results.filter((r) => r.confirmed !== undefined).map((r) => `${r.id}:${r.confirmed ? r.confirmedValue : "not confirmed"}`),
  preToolSpeechResponses: results.reduce((a, r) => a + (r.preToolSpeech ?? 0), 0),
  interruption: results.filter((r) => r.interruptCleared !== undefined).map((r) => `${r.id}:cleared=${r.interruptCleared},notConfirmed=${r.notConfirmedAfterInterrupt}`),
  firstAudibleMs: { n: lat.length, median: lat.length ? lat[Math.floor(lat.length / 2)] : null, min: lat[0] ?? null, max: lat.at(-1) ?? null },
};
console.log(JSON.stringify(summary, null, 1));
await mkdir(".smoke", { recursive: true });
await writeFile(`.smoke/name-eval-${LABEL}.json`, JSON.stringify({ at: new Date().toISOString(), method: "Chrome headless + fake mic with synthetic TTS/noise; real WebRTC to OpenAI Realtime; fresh session per case", summary, results }, null, 2));
console.log(`report: .smoke/name-eval-${LABEL}.json`);

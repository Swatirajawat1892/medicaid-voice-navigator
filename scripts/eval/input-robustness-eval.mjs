// TASK-002.2 input robustness evaluation: transcription configs A-D and audio
// input settings, over SYNTHETIC speech fixtures AND noise-only fixtures
// (silence floor, room tone, reversed-speech babble, TTS toddler babble, hum +
// clicks, quiet distant speech). Real OpenAI Realtime sessions over WebSocket,
// same server VAD/transcription path as the app; auto-responses are off, so
// this measures VAD commits and transcripts only (no model replies).
// Nothing here is a human recording. Output: .smoke/input-robustness-eval.json
// (git-ignored).
// Usage: node --env-file=.env scripts/eval/input-robustness-eval.mjs [--part=transcription|audio|all] [--reps=N]
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import OpenAI from "openai";
import WebSocket from "ws";
import { openPaidRun } from "../../src/cost/budget.ts";

const paid = openPaidRun({ script: "input-robustness-eval", scenarios: [{ id: "all", title: "VAD and transcription settings on fixtures", calls: 24, minutes: 20 }] });

const KEY = process.env.OPENAI_API_KEY;
if (!KEY) throw new Error("OPENAI_API_KEY missing");
const arg = (name, dflt) => (process.argv.find((a) => a.startsWith(`--${name}=`)) ?? `--${name}=${dflt}`).split("=")[1];
const PART = arg("part", "all");
const REPS = Number(arg("reps", "1"));
const REALTIME_MODEL = "gpt-realtime-2.1";
const RATE = 24000;
const INDIAN = "Speak naturally with an Indian English accent.";

// Must match src/integrations/realtime/session-config.ts.
const DOMAIN_PROMPT =
  "An English conversation in which a person applies for Ohio Medicaid. Expect personal first names, sometimes spelled letter by letter, short answers such as yes, no, yeah, nope, correct, that's right, and hesitations such as um and uh. Write in English using Latin letters.";
const NEUTRAL_PROMPT =
  "Transcribe audible English speech faithfully and verbatim. Preserve spoken names and spelling. Do not infer an expected answer or complete unfinished sentences. Do not invent words from unintelligible sounds or silence.";

// kind: speech (expected text) or noise (no speech expected).
const FIXTURES = [
  { id: "short_yes", kind: "speech", voice: "alloy", seg: ["Yes."], expected: "yes" },
  { id: "short_no", kind: "speech", voice: "coral", seg: ["No."], expected: "no" },
  { id: "no_wrong", kind: "speech", voice: "coral", seg: ["No, that's wrong."], expected: "no that's wrong" },
  { id: "yes_thats_correct_indian", kind: "speech", voice: "alloy", instr: INDIAN, seg: ["Yes, that's correct."], expected: "yes that's correct" },
  { id: "name_maria", kind: "speech", voice: "alloy", seg: ["My first name is Maria."], expected: "my first name is maria", name: "Maria" },
  { id: "name_bare_priya", kind: "speech", voice: "coral", instr: INDIAN, seg: ["Priya."], expected: "priya", name: "Priya" },
  { id: "spelled_siobhan", kind: "speech", voice: "coral", seg: ["It's Siobhan.", 400, "S, I, O, B, H, A, N."], expected: "it's siobhan s i o b h a n", name: "Siobhan" },
  { id: "hesitation_anjali_indian", kind: "speech", voice: "coral", instr: INDIAN, seg: ["Um, my first name is", 900, "uh, Anjali."], expected: "my first name is anjali", name: "Anjali" },
  { id: "intro_lets_start", kind: "speech", voice: "sage", seg: ["Great. Now let's start."], expected: "great now let's start" },
  { id: "intro_ready", kind: "speech", voice: "alloy", seg: ["I'm ready."], expected: "i'm ready" },
  { id: "friend_emily", kind: "speech", voice: "coral", seg: ["My friend's name is Emily."], expected: "my friend's name is emily" },
  { id: "noise_silence_floor", kind: "noise", gen: "floor", ms: 6000 },
  { id: "noise_room_tone", kind: "noise", gen: "brown", ms: 6000 },
  { id: "noise_reversed_babble", kind: "noise", gen: "reversed" },
  { id: "noise_toddler_babble", kind: "noise", gen: "toddler" },
  { id: "noise_hum_clicks", kind: "noise", gen: "hum_clicks", ms: 6000 },
  { id: "noise_distant_speech", kind: "noise", gen: "distant" },
];

const T = (model, prompt) => ({ model, language: "en", ...(prompt ? { prompt } : {}) });
const BASE_VAD = { type: "server_vad", threshold: 0.5, prefix_padding_ms: 300, silence_duration_ms: 500 };
const TRANSCRIPTION_CONFIGS = [
  { id: "A:mini/no-prompt", transcription: T("gpt-4o-mini-transcribe"), vad: BASE_VAD, nr: null },
  { id: "B:full/no-prompt", transcription: T("gpt-4o-transcribe"), vad: BASE_VAD, nr: null },
  { id: "C:full/neutral", transcription: T("gpt-4o-transcribe", NEUTRAL_PROMPT), vad: BASE_VAD, nr: null },
  { id: "D:full/domain (TASK-002.1 default)", transcription: T("gpt-4o-transcribe", DOMAIN_PROMPT), vad: BASE_VAD, nr: null },
  // The owner's local .env during human testing set gpt-4o-mini-transcribe, so the
  // effective config was mini + domain prompt.
  { id: "E:mini/domain (owner effective)", transcription: T("gpt-4o-mini-transcribe", DOMAIN_PROMPT), vad: BASE_VAD, nr: null },
];
// One factor at a time against a retained baseline (transcription C).
const C = T("gpt-4o-transcribe", NEUTRAL_PROMPT);
const AUDIO_CONFIGS = [
  { id: "baseline thr0.5 nr:off sil500", transcription: C, vad: BASE_VAD, nr: null },
  { id: "thr0.65", transcription: C, vad: { ...BASE_VAD, threshold: 0.65 }, nr: null },
  { id: "thr0.75", transcription: C, vad: { ...BASE_VAD, threshold: 0.75 }, nr: null },
  { id: "sil700", transcription: C, vad: { ...BASE_VAD, silence_duration_ms: 700 }, nr: null },
  { id: "nr:near_field", transcription: C, vad: BASE_VAD, nr: "near_field" },
  { id: "nr:far_field", transcription: C, vad: BASE_VAD, nr: "far_field" },
  { id: "combo thr0.65 nr:far_field", transcription: C, vad: { ...BASE_VAD, threshold: 0.65 }, nr: "far_field" },
];

// ---------- audio ----------
const client = new OpenAI();
const silence = (ms) => new Int16Array(Math.round((RATE * ms) / 1000));
const clamp = (x) => Math.max(-32768, Math.min(32767, Math.round(x)));
function pcmFromWav(buf) {
  let o = 12;
  while (o < buf.length) {
    const id = buf.toString("ascii", o, o + 4);
    const size = buf.readUInt32LE(o + 4);
    if (id === "fmt " && (buf.readUInt32LE(o + 12) !== RATE || buf.readUInt16LE(o + 10) !== 1)) throw new Error("unexpected wav format");
    if (id === "data") return new Int16Array(buf.buffer.slice(buf.byteOffset + o + 8, buf.byteOffset + buf.length - ((buf.length - o - 8) % 2)));
    o += 8 + size;
  }
  throw new Error("no data chunk");
}
async function tts(text, voice, instructions) {
  const key = createHash("sha256").update(JSON.stringify([text, voice, instructions ?? ""])).digest("hex").slice(0, 16);
  const path = `.smoke/fixtures/${key}.wav`;
  let buf;
  try {
    buf = await readFile(path);
  } catch {
    paid.tts(text);
    const res = await client.audio.speech.create({ model: "gpt-4o-mini-tts", voice, input: text, response_format: "wav", ...(instructions ? { instructions } : {}) });
    buf = Buffer.from(await res.arrayBuffer());
    await writeFile(path, buf);
  }
  return pcmFromWav(buf);
}
const gain = (pcm, g) => pcm.map((s) => clamp(s * g));
function concat(parts) {
  const out = new Int16Array(parts.reduce((n, p) => n + p.length, 0));
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}
function mix(a, b) {
  const out = new Int16Array(Math.max(a.length, b.length));
  for (let i = 0; i < out.length; i++) out[i] = clamp((a[i] ?? 0) + (b[i] ?? 0));
  return out;
}
function floor(pcm) {
  return pcm.map((s) => clamp(s + (Math.random() * 2 - 1) * 65)); // ~ -54 dBFS, like a real mic
}
function brown(ms, amp) {
  const out = silence(ms);
  let last = 0;
  for (let i = 0; i < out.length; i++) {
    last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02;
    out[i] = clamp(last * amp * 3.5);
  }
  return out;
}
function humClicks(ms) {
  const out = silence(ms);
  for (let i = 0; i < out.length; i++) out[i] = clamp(300 * Math.sin((2 * Math.PI * 120 * i) / RATE));
  for (let c = 0; c < 14; c++) {
    const at = Math.floor(Math.random() * (out.length - 400));
    for (let k = 0; k < 240; k++) out[at + k] = clamp(out[at + k] + 9000 * Math.exp(-k / 30) * (Math.random() * 2 - 1));
  }
  return out;
}
async function noiseFixture(f) {
  switch (f.gen) {
    case "floor":
      return silence(f.ms);
    case "brown":
      return brown(f.ms, 900); // ~ -38 dBFS room tone
    case "hum_clicks":
      return humClicks(f.ms);
    case "reversed": {
      // Speech-like but unintelligible: two overlapping reversed TTS voices.
      const a = (await tts("The children were playing in the garden and laughing all afternoon long.", "alloy")).slice().reverse();
      const b = (await tts("Can you pass me the blue cup from the kitchen table, please?", "coral")).slice().reverse();
      return concat([gain(mix(a, concat([silence(700), b])), 0.5), silence(1500)]);
    }
    case "toddler": {
      const t = await tts("Ba ba ba! Da, da-da. Goo goo ga. Mmm, ba!", "sage", "You are a playful toddler babbling nonsense syllables, not real words, with a high, sing-song voice.");
      return concat([gain(t, 0.6), silence(1500)]);
    }
    case "distant": {
      // Quiet background talk (e.g. a TV in another room), ~ -24 dB.
      const t = await tts("And in tonight's weather, expect light rain moving across the valley after midnight.", "ash");
      return concat([gain(t, 0.06), silence(1500)]);
    }
  }
  throw new Error(`unknown generator ${f.gen}`);
}
async function buildFixture(f) {
  if (f.kind === "noise") return floor(concat([silence(300), await noiseFixture(f), silence(2500)]));
  const parts = [silence(300)];
  for (const s of f.seg) parts.push(typeof s === "number" ? silence(s) : await tts(s, f.voice, f.instr));
  parts.push(silence(3000));
  return floor(concat(parts));
}

// ---------- scoring ----------
const FILLERS = new Set(["um", "uh", "er", "erm", "hmm", "ah"]);
const words = (s) =>
  s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[’']/g, "'").replace(/[^\p{L}\p{N}' ]+/gu, " ").split(/\s+/).filter((w) => w && !FILLERS.has(w));
function wer(ref, hyp) {
  const r = words(ref), h = words(hyp);
  const d = Array.from({ length: r.length + 1 }, (_, i) => [i, ...Array(h.length).fill(0)]);
  for (let j = 1; j <= h.length; j++) d[0][j] = j;
  for (let i = 1; i <= r.length; i++)
    for (let j = 1; j <= h.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (r[i - 1] === h[j - 1] ? 0 : 1));
  return r.length ? d[r.length][h.length] / r.length : h.length ? 1 : 0;
}
const letters = (s) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}]/gu, "");
const AFFIRM = /\b(yes|yeah|yep|correct|that'?s right|right)\b/i;

// ---------- realtime session runner ----------
function runConfig(config, fixtures) {
  return new Promise((resolve, reject) => {
    const paidCall = paid.begin(0.83, { component: "evaluation" });
    const ws = new WebSocket(`wss://api.openai.com/v1/realtime?model=${REALTIME_MODEL}`, { headers: { Authorization: `Bearer ${KEY}` } });
    ws.on("close", () => paid.end(paidCall));
    const results = [];
    let effective = null;
    let current = null;
    const errors = [];
    const send = (e) => ws.send(JSON.stringify(e));
    ws.on("error", reject);
    ws.on("message", (raw) => {
      const ev = JSON.parse(raw.toString());
      if (ev.type === "session.updated") effective = { turn_detection: ev.session?.audio?.input?.turn_detection ?? null, noise_reduction: ev.session?.audio?.input?.noise_reduction ?? null, transcription: ev.session?.audio?.input?.transcription ?? null };
      if (ev.type === "error") errors.push(ev.error?.code ?? ev.error?.type);
      if (!current) return;
      if (ev.type === "input_audio_buffer.speech_started") current.lastStart = ev.audio_start_ms;
      if (ev.type === "input_audio_buffer.speech_stopped") current.lastEnd = ev.audio_end_ms;
      if (ev.type === "input_audio_buffer.committed")
        current.items.set(ev.item_id, { transcript: null, failed: false, logprobs: null, committedAt: Date.now(), speechMs: current.lastEnd != null && current.lastStart != null ? current.lastEnd - current.lastStart : null });
      if (ev.type === "conversation.item.input_audio_transcription.completed") {
        const it = current.items.get(ev.item_id) ?? {};
        current.items.set(ev.item_id, { ...it, transcript: ev.transcript, logprobs: ev.logprobs ?? null, latencyMs: it.committedAt ? Date.now() - it.committedAt : null });
      }
      if (ev.type === "conversation.item.input_audio_transcription.failed") current.items.set(ev.item_id, { ...(current.items.get(ev.item_id) ?? {}), transcript: null, failed: true });
    });
    ws.on("open", async () => {
      send({
        type: "session.update",
        session: {
          type: "realtime",
          output_modalities: ["text"],
          include: ["item.input_audio_transcription.logprobs"],
          audio: {
            input: {
              format: { type: "audio/pcm", rate: RATE },
              noise_reduction: config.nr ? { type: config.nr } : null,
              transcription: config.transcription,
              turn_detection: { ...config.vad, create_response: false, interrupt_response: false },
            },
          },
        },
      });
      await new Promise((r) => setTimeout(r, 1200));
      for (const f of fixtures) {
        current = { items: new Map(), lastStart: null, lastEnd: null };
        send({ type: "input_audio_buffer.clear" });
        const chunk = RATE / 10; // 100 ms
        for (let i = 0; i < f.pcm.length; i += chunk) {
          const slice = f.pcm.subarray(i, i + chunk);
          send({ type: "input_audio_buffer.append", audio: Buffer.from(slice.buffer, slice.byteOffset, slice.byteLength).toString("base64") });
          await new Promise((r) => setTimeout(r, 50)); // 2x real time
        }
        const end = Date.now() + 8000;
        const quietUntil = Date.now() + 2500;
        while (Date.now() < end) {
          const its = [...current.items.values()];
          if (its.length && its.every((x) => x.transcript !== null || x.failed)) break;
          if (!its.length && Date.now() > quietUntil) break;
          await new Promise((r) => setTimeout(r, 100));
        }
        await new Promise((r) => setTimeout(r, 300));
        const its = [...current.items.values()];
        const turns = its.map((x) => ({
          transcript: x.transcript ?? (x.failed ? "[failed]" : "[missing]"),
          speechMs: x.speechMs ?? null,
          minTokenProb: x.logprobs?.length ? Math.round(Math.exp(Math.min(...x.logprobs.map((l) => l.logprob))) * 1000) / 1000 : null,
          meanTokenProb: x.logprobs?.length ? Math.round(Math.exp(x.logprobs.reduce((a, l) => a + l.logprob, 0) / x.logprobs.length) * 1000) / 1000 : null,
          latencyMs: x.latencyMs ?? null,
        }));
        const transcript = turns.map((t) => t.transcript).join(" | ");
        const lexical = turns.filter((t) => words(t.transcript.replace(/^\[(failed|missing)\]$/, "")).length > 0);
        results.push({
          fixture: f.id,
          kind: f.kind,
          expected: f.expected ?? null,
          commits: its.length,
          turns,
          ...(f.kind === "speech"
            ? { wer: Math.round(wer(f.expected, transcript.replaceAll("|", " ")) * 100) / 100, nameCorrect: f.name ? letters(transcript).includes(letters(f.name)) : null, detected: its.length > 0 }
            : { phantomLexical: lexical.length, phantomAffirmation: turns.some((t) => AFFIRM.test(t.transcript)) }),
        });
      }
      ws.close();
      resolve({ config: config.id, requested: { transcription: config.transcription.model, prompt: config.transcription.prompt === NEUTRAL_PROMPT ? "neutral" : config.transcription.prompt ? "domain" : "none", vad: config.vad, nr: config.nr }, effective, errors, results });
    });
  });
}

function summarize(run) {
  const speech = run.results.filter((r) => r.kind === "speech");
  const noise = run.results.filter((r) => r.kind === "noise");
  const named = speech.filter((x) => x.nameCorrect !== null);
  return {
    config: run.config,
    speechDetected: `${speech.filter((r) => r.detected).length}/${speech.length}`,
    speechMeanWER: Math.round((speech.reduce((a, x) => a + x.wer, 0) / speech.length) * 100) / 100,
    namesCorrect: `${named.filter((x) => x.nameCorrect).length}/${named.length}`,
    noiseFixturesWithCommit: `${noise.filter((r) => r.commits > 0).length}/${noise.length}`,
    noiseCommits: noise.reduce((a, r) => a + r.commits, 0),
    noisePhantomLexicalTurns: noise.reduce((a, r) => a + r.phantomLexical, 0),
    noisePhantomAffirmations: noise.filter((r) => r.phantomAffirmation).length,
    noiseTranscripts: noise.filter((r) => r.commits > 0).map((r) => `${r.fixture}: ${r.turns.map((t) => `${JSON.stringify(t.transcript)}(min ${t.minTokenProb}, ${t.speechMs}ms)`).join(" | ")}`),
  };
}

await mkdir(".smoke/fixtures", { recursive: true });
const fixtures = [];
for (const f of FIXTURES) fixtures.push({ ...f, pcm: await buildFixture(f) });
console.log(`fixtures ready: ${fixtures.length} (${FIXTURES.filter((f) => f.kind === "noise").length} noise-only)`);

const startedAt = new Date().toISOString();
const out = { startedAt, realtimeModel: REALTIME_MODEL, method: "synthetic TTS + generated noise, PCM16 24 kHz, -54 dBFS floor, 2x real-time, WebSocket Realtime session, auto-responses off", neutralPrompt: NEUTRAL_PROMPT, domainPrompt: DOMAIN_PROMPT, transcriptionRuns: [], audioRuns: [] };
for (let rep = 1; rep <= REPS; rep++) {
  if (PART === "all" || PART === "transcription") {
    const batch = await Promise.all(TRANSCRIPTION_CONFIGS.map((c) => runConfig(c, fixtures)));
    for (const b of batch) {
      out.transcriptionRuns.push({ ...b, rep });
      console.log(JSON.stringify({ part: "transcription", rep, ...summarize(b) }));
    }
  }
  if (PART === "all" || PART === "audio") {
    const batch = await Promise.all(AUDIO_CONFIGS.map((c) => runConfig(c, fixtures)));
    for (const b of batch) {
      out.audioRuns.push({ ...b, rep });
      console.log(JSON.stringify({ part: "audio", rep, ...summarize(b), effective: b.effective }));
    }
  }
}
await writeFile(".smoke/input-robustness-eval.json", JSON.stringify(out, null, 2));
console.log("report: .smoke/input-robustness-eval.json");

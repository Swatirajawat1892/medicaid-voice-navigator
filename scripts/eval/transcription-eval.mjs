// Transcription + VAD segmentation evaluation over real OpenAI Realtime
// sessions (WebSocket, same server-side VAD/transcription path as the app;
// auto-responses disabled). Fixtures are SYNTHETIC TTS speech of fictional
// text; "Indian English accent" fixtures are TTS voice instructions, not real
// speaker recordings. Output: .smoke/transcription-eval.json (git-ignored).
// Usage: node --env-file=.env scripts/eval/transcription-eval.mjs
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import OpenAI from "openai";
import WebSocket from "ws";
import { openPaidRun } from "../../src/cost/budget.ts";

const paid = openPaidRun({ script: "transcription-eval", scenarios: [{ id: "all", title: "transcription models on fixtures", calls: 12, minutes: 15 }] });

const KEY = process.env.OPENAI_API_KEY;
if (!KEY) throw new Error("OPENAI_API_KEY missing");
const REALTIME_MODEL = "gpt-realtime-2.1";
const RATE = 24000;
const INDIAN = "Speak naturally with an Indian English accent.";
const PUNJABI = "Speak naturally with a Punjabi-influenced Indian English accent.";
const DOMAIN_PROMPT =
  "An English conversation in which a person applies for Ohio Medicaid. Expect personal first names, sometimes spelled letter by letter, short answers such as yes, no, yeah, nope, correct, that's right, and hesitations such as um and uh. Write in English using Latin letters.";

// segments: strings (speech) or numbers (silence ms)
const FIXTURES = [
  { id: "short_yes", voice: "alloy", seg: ["Yes."], expected: "yes" },
  { id: "short_no", voice: "coral", seg: ["No."], expected: "no" },
  { id: "short_yeah_indian", voice: "sage", instr: INDIAN, seg: ["Yeah."], expected: "yeah" },
  { id: "short_correct", voice: "alloy", seg: ["Correct."], expected: "correct" },
  { id: "short_mmhm", voice: "coral", seg: ["Mm-hmm."], expected: "mm hmm" },
  { id: "fragment_uh", voice: "sage", seg: ["Uh."], expected: "uh" },
  { id: "yes_thats_correct_indian", voice: "alloy", instr: INDIAN, seg: ["Yes, that's correct."], expected: "yes that's correct" },
  { id: "no_wrong", voice: "coral", seg: ["No, that's wrong."], expected: "no that's wrong" },
  { id: "name_maria", voice: "alloy", seg: ["My first name is Maria."], expected: "my first name is maria", name: "Maria" },
  { id: "name_priya_indian", voice: "coral", instr: INDIAN, seg: ["My first name is Priya."], expected: "my first name is priya", name: "Priya" },
  { id: "name_gurpreet_punjabi", voice: "sage", instr: PUNJABI, seg: ["My name is Gurpreet."], expected: "my name is gurpreet", name: "Gurpreet" },
  { id: "name_oluwaseun", voice: "alloy", seg: ["My first name is Oluwaseun."], expected: "my first name is oluwaseun", name: "Oluwaseun" },
  { id: "spelled_siobhan", voice: "coral", seg: ["It's Siobhan.", 400, "S, I, O, B, H, A, N."], expected: "it's siobhan s i o b h a n", name: "Siobhan" },
  { id: "spelled_harpreet_punjabi", voice: "sage", instr: PUNJABI, seg: ["Harpreet.", 400, "H, A, R, P, R, E, E, T."], expected: "harpreet h a r p r e e t", name: "Harpreet" },
  { id: "hesitation_anjali_indian", voice: "coral", instr: INDIAN, seg: ["Um, my first name is", 900, "uh, Anjali."], expected: "my first name is anjali", name: "Anjali" },
  { id: "hesitation_yes", voice: "alloy", seg: ["Uh,", 700, "yes, that's right."], expected: "yes that's right" },
];

const CONFIGS = [
  { id: "mini", transcription: { model: "gpt-4o-mini-transcribe", language: "en" }, vad: { type: "server_vad" } },
  { id: "mini+prompt", transcription: { model: "gpt-4o-mini-transcribe", language: "en", prompt: DOMAIN_PROMPT }, vad: { type: "server_vad" } },
  { id: "full", transcription: { model: "gpt-4o-transcribe", language: "en" }, vad: { type: "server_vad" } },
  { id: "full+prompt", transcription: { model: "gpt-4o-transcribe", language: "en", prompt: DOMAIN_PROMPT }, vad: { type: "server_vad" } },
];
const VAD_CONFIGS = (transcription) => [
  { id: "vad:server_default", transcription, vad: { type: "server_vad" } },
  { id: "vad:server_silence800", transcription, vad: { type: "server_vad", silence_duration_ms: 800 } },
  { id: "vad:semantic_auto", transcription, vad: { type: "semantic_vad", eagerness: "auto" } },
];

// ---------- audio fixtures ----------
const client = new OpenAI();
const silence = (ms) => new Int16Array(Math.round((RATE * ms) / 1000));
function pcmFromWav(buf) {
  let o = 12;
  while (o < buf.length) {
    const id = buf.toString("ascii", o, o + 4);
    const size = buf.readUInt32LE(o + 4);
    if (id === "fmt ") {
      if (buf.readUInt32LE(o + 12) !== RATE || buf.readUInt16LE(o + 10) !== 1) throw new Error("unexpected wav format");
    }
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
function withNoise(pcm) {
  const out = new Int16Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) out[i] = Math.max(-32768, Math.min(32767, pcm[i] + Math.round((Math.random() * 2 - 1) * 65)));
  return out; // ~ -54 dBFS noise floor, like a real mic
}
async function buildFixture(f) {
  const parts = [silence(300)];
  for (const s of f.seg) parts.push(typeof s === "number" ? silence(s) : await tts(s, f.voice, f.instr));
  parts.push(silence(3000));
  const total = parts.reduce((n, p) => n + p.length, 0);
  const pcm = new Int16Array(total);
  let off = 0;
  for (const p of parts) {
    pcm.set(p, off);
    off += p.length;
  }
  return withNoise(pcm);
}

// ---------- scoring ----------
const FILLERS = new Set(["um", "uh", "er", "erm", "hmm", "ah"]);
const canon = (w) => (/^(m+h+m+|mm+|m+hm+)$/.test(w) ? "mmhmm" : w);
const words = (s) =>
  s.replace(/\bmm[- ]hmm\b/gi, "mmhmm").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[’']/g, "'").replace(/[^\p{L}\p{N}' ]+/gu, " ").split(/\s+/).filter((w) => w && !FILLERS.has(w)).map(canon);
function wer(ref, hyp) {
  const r = words(ref), h = words(hyp);
  const d = Array.from({ length: r.length + 1 }, (_, i) => [i, ...Array(h.length).fill(0)]);
  for (let j = 1; j <= h.length; j++) d[0][j] = j;
  for (let i = 1; i <= r.length; i++)
    for (let j = 1; j <= h.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (r[i - 1] === h[j - 1] ? 0 : 1));
  return r.length ? d[r.length][h.length] / r.length : h.length ? 1 : 0;
}
const letters = (s) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}]/gu, "");
const nonLatin = (s) => [...s].some((c) => /\p{L}/u.test(c) && !/\p{Script=Latin}/u.test(c));

// ---------- realtime session runner ----------
function runConfig(config, fixtures) {
  return new Promise((resolve, reject) => {
    const paidCall = paid.begin(1.25, { component: "evaluation" });
    const ws = new WebSocket(`wss://api.openai.com/v1/realtime?model=${REALTIME_MODEL}`, { headers: { Authorization: `Bearer ${KEY}` } });
    ws.on("close", () => paid.end(paidCall));
    const results = [];
    let effectiveVad = null;
    let current = null;
    const send = (e) => ws.send(JSON.stringify(e));
    ws.on("error", reject);
    ws.on("message", (raw) => {
      const ev = JSON.parse(raw.toString());
      if (ev.type === "session.updated") effectiveVad = ev.session?.audio?.input?.turn_detection ?? null;
      if (ev.type === "error") console.error(`[${config.id}] error`, ev.error?.code ?? ev.error?.type);
      if (!current) return;
      if (ev.type === "input_audio_buffer.committed") current.items.set(ev.item_id, { transcript: null, failed: false, logprobs: null, committedAt: Date.now() });
      if (ev.type === "conversation.item.input_audio_transcription.completed") {
        const it = current.items.get(ev.item_id) ?? {};
        current.items.set(ev.item_id, { ...it, transcript: ev.transcript, logprobs: ev.logprobs ?? null, latencyMs: it.committedAt ? Date.now() - it.committedAt : null });
      }
      if (ev.type === "conversation.item.input_audio_transcription.failed") current.items.set(ev.item_id, { transcript: null, failed: true, logprobs: null });
    });
    ws.on("open", async () => {
      send({
        type: "session.update",
        session: {
          type: "realtime",
          output_modalities: ["text"],
          include: ["item.input_audio_transcription.logprobs"],
          audio: { input: { format: { type: "audio/pcm", rate: RATE }, transcription: config.transcription, turn_detection: { ...config.vad, create_response: false, interrupt_response: false } } },
        },
      });
      await new Promise((r) => setTimeout(r, 1200));
      for (const f of fixtures) {
        current = { items: new Map() };
        send({ type: "input_audio_buffer.clear" });
        const chunk = RATE / 10; // 100 ms
        for (let i = 0; i < f.pcm.length; i += chunk) {
          const slice = f.pcm.subarray(i, i + chunk);
          send({ type: "input_audio_buffer.append", audio: Buffer.from(slice.buffer, slice.byteOffset, slice.byteLength).toString("base64") });
          await new Promise((r) => setTimeout(r, 50)); // 2x real time
        }
        const end = Date.now() + 8000;
        while (Date.now() < end) {
          const its = [...current.items.values()];
          if (its.length && its.every((x) => x.transcript !== null || x.failed)) break;
          await new Promise((r) => setTimeout(r, 100));
        }
        await new Promise((r) => setTimeout(r, 300));
        const its = [...current.items.values()];
        const transcript = its.map((x) => x.transcript ?? (x.failed ? "[failed]" : "[missing]")).join(" | ");
        const lps = its.flatMap((x) => (x.logprobs ?? []).map((l) => l.logprob));
        results.push({
          fixture: f.id,
          expected: f.expected,
          transcript,
          turns: its.length,
          wer: Math.round(wer(f.expected, transcript.replaceAll("|", " ")) * 100) / 100,
          nameCorrect: f.name ? letters(transcript).includes(letters(f.name)) : null,
          unexpectedScript: nonLatin(transcript),
          meanTokenProb: lps.length ? Math.round(Math.exp(lps.reduce((a, b) => a + b, 0) / lps.length) * 100) / 100 : null,
          transcriptLatencyMs: its.map((x) => x.latencyMs).filter((x) => typeof x === "number"),
          minTokenProb: lps.length ? Math.round(Math.exp(Math.min(...lps)) * 100) / 100 : null,
        });
      }
      ws.close();
      resolve({ config: config.id, transcription: config.transcription.model, prompt: Boolean(config.transcription.prompt), vadRequested: config.vad, vadEffective: effectiveVad, results });
    });
  });
}

function summarize(run) {
  const r = run.results;
  const named = r.filter((x) => x.nameCorrect !== null);
  return {
    config: run.config,
    meanWER: Math.round((r.reduce((a, x) => a + x.wer, 0) / r.length) * 100) / 100,
    exactFixtures: `${r.filter((x) => x.wer === 0).length}/${r.length}`,
    namesCorrect: `${named.filter((x) => x.nameCorrect).length}/${named.length}`,
    unexpectedScript: r.filter((x) => x.unexpectedScript).length,
    multiTurnFixtures: r.filter((x) => x.turns > 1).map((x) => `${x.fixture}:${x.turns}`),
    zeroTurnFixtures: r.filter((x) => x.turns === 0).map((x) => x.fixture),
    transcriptLatencyMedianMs: (() => { const l = r.flatMap((x) => x.transcriptLatencyMs ?? []).sort((a, b) => a - b); return l.length ? l[Math.floor(l.length / 2)] : null; })(),
    transcriptLatencyMaxMs: Math.max(...r.flatMap((x) => x.transcriptLatencyMs ?? [0])),
  };
}

await mkdir(".smoke/fixtures", { recursive: true });
const fixtures = [];
for (const f of FIXTURES) fixtures.push({ ...f, pcm: await buildFixture(f) });
console.log(`fixtures ready: ${fixtures.length}`);

const startedAt = new Date().toISOString();
const REPS = Number(process.env.EVAL_REPS ?? 1);
const runs = [];
for (let rep = 1; rep <= REPS; rep++) {
  const batch = await Promise.all(CONFIGS.map((c) => runConfig(c, fixtures)));
  for (const b of batch) runs.push({ ...b, rep });
}
for (const run of runs) console.log(JSON.stringify({ rep: run.rep, ...summarize(run) }));
if (process.env.SKIP_VAD === "1") {
  await writeFile(".smoke/transcription-eval-reps.json", JSON.stringify({ startedAt, realtimeModel: REALTIME_MODEL, domainPrompt: DOMAIN_PROMPT, runs }, null, 2));
  console.log("report: .smoke/transcription-eval-reps.json");
  process.exit(0);
}
const mode = process.argv[2] ?? "full+prompt";
const chosen = CONFIGS.find((c) => c.id === mode)?.transcription ?? CONFIGS[3].transcription;
const vadRuns = await Promise.all(VAD_CONFIGS(chosen).map((c) => runConfig(c, fixtures)));
for (const run of vadRuns) console.log(JSON.stringify({ ...summarize(run), vadEffective: run.vadEffective }));
await writeFile(".smoke/transcription-eval.json", JSON.stringify({ startedAt, realtimeModel: REALTIME_MODEL, domainPrompt: DOMAIN_PROMPT, runs, vadRuns }, null, 2));
console.log("report: .smoke/transcription-eval.json");

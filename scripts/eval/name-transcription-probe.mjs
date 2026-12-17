// TASK-002.3 probe: how the app's transcription path hears name utterances
// (spoken + spelled), with token logprobs, VAD segmentation and speech ms.
// Same session config as the app defaults (gpt-4o-transcribe, neutral prompt,
// far_field noise reduction, server_vad 0.5/500/300, auto-responses off).
// Also verifies live which events acknowledge conversation.item.delete and
// conversation.item.create (client-chosen item id).
// SYNTHETIC TTS only. Output: .smoke/name-probe.json (git-ignored).
// Usage: node --env-file=.env scripts/eval/name-transcription-probe.mjs [--reps=N]
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import OpenAI from "openai";
import WebSocket from "ws";
import { openPaidRun } from "../../src/cost/budget.ts";

const paid = openPaidRun({ script: "name-transcription-probe", scenarios: [{ id: "all", title: "transcription of spoken names", calls: 6, minutes: 8 }] });

const KEY = process.env.OPENAI_API_KEY;
if (!KEY) throw new Error("OPENAI_API_KEY missing");
const REPS = Number((process.argv.find((a) => a.startsWith("--reps=")) ?? "--reps=1").split("=")[1]);
const RATE = 24000;
const INDIAN = "Speak naturally with an Indian English accent.";
const NEUTRAL_PROMPT =
  "Transcribe audible English speech faithfully and verbatim. Preserve spoken names and spelling. Do not infer an expected answer or complete unfinished sentences. Do not invent words from unintelligible sounds or silence.";

// TTS text uses ", " between letters so the voice spells them one by one.
export const NAME_FIXTURES = [
  { id: "intro", text: "Great, now let's start." },
  { id: "surbhi_spoken", text: "My first name is Surbhi.", instr: INDIAN },
  { id: "surbhi_spelled", text: "My first name is Surbhi, S, U, R, B, H, I.", instr: INDIAN },
  { id: "surpi_spelled_surbhi", text: "My name is Surpi, spelled S, U, R, B, H, I.", instr: INDIAN },
  { id: "letters_only", text: "S, U, R, B, H, I.", instr: INDIAN },
  { id: "sourabh_spelled", text: "My name is Sourabh, S, O, U, R, A, B, H.", instr: INDIAN },
  { id: "priya", text: "My name is Priya.", instr: INDIAN },
  { id: "sara_actually_sarah", text: "My name is Sara, actually S, A, R, A, H." },
  { id: "maria_actually_marie", text: "My name is Maria. Actually, it's Marie." },
  { id: "friend_emily", text: "My friend's name is Emily." },
  { id: "maria_and_friend_emily", text: "I'm Maria and this is my friend Emily." },
];

const client = new OpenAI();
function pcmFromWav(buf) {
  let o = 12;
  while (o < buf.length) {
    const id = buf.toString("ascii", o, o + 4);
    const size = buf.readUInt32LE(o + 4);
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
const withFloor = (pcm) => pcm.map((s) => Math.max(-32768, Math.min(32767, Math.round(s + (Math.random() * 2 - 1) * 65))));
function pad(pcm) {
  const out = new Int16Array(pcm.length + RATE * 3.3);
  out.set(pcm, RATE * 0.3);
  return withFloor(out);
}

function run(fixtures, voice) {
  return new Promise((resolve, reject) => {
    const paidCall = paid.begin(1.33, { component: "evaluation" });
    const ws = new WebSocket("wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1", { headers: { Authorization: `Bearer ${KEY}` } });
    ws.on("close", () => paid.end(paidCall));
    const results = [];
    const acks = [];
    let current = null;
    const send = (e) => ws.send(JSON.stringify(e));
    ws.on("error", reject);
    ws.on("message", (raw) => {
      const ev = JSON.parse(raw.toString());
      if (ev.type?.startsWith("conversation.item.") && !ev.type.includes("transcription")) acks.push({ type: ev.type, itemId: ev.item_id ?? ev.item?.id ?? null, role: ev.item?.role ?? null });
      if (ev.type === "error") acks.push({ type: "error", code: ev.error?.code, eventId: ev.error?.event_id ?? null });
      if (!current) return;
      if (ev.type === "input_audio_buffer.speech_started") current.start = ev.audio_start_ms;
      if (ev.type === "input_audio_buffer.speech_stopped") current.end = ev.audio_end_ms;
      if (ev.type === "input_audio_buffer.committed") current.items.set(ev.item_id, { speechMs: current.end - current.start, transcript: null, logprobs: null });
      if (ev.type === "conversation.item.input_audio_transcription.completed") {
        const it = current.items.get(ev.item_id) ?? {};
        current.items.set(ev.item_id, { ...it, transcript: ev.transcript, logprobs: ev.logprobs ?? null });
      }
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
              noise_reduction: { type: "far_field" },
              transcription: { model: "gpt-4o-transcribe", language: "en", prompt: NEUTRAL_PROMPT },
              turn_detection: { type: "server_vad", threshold: 0.5, prefix_padding_ms: 300, silence_duration_ms: 500, create_response: false, interrupt_response: false },
            },
          },
        },
      });
      await new Promise((r) => setTimeout(r, 1200));
      for (const f of fixtures) {
        current = { items: new Map(), start: null, end: null };
        const pcm = pad(await tts(f.text, voice, f.instr));
        for (let i = 0; i < pcm.length; i += RATE / 10) {
          const slice = pcm.subarray(i, i + RATE / 10);
          send({ type: "input_audio_buffer.append", audio: Buffer.from(slice.buffer, slice.byteOffset, slice.byteLength).toString("base64") });
          await new Promise((r) => setTimeout(r, 50));
        }
        const end = Date.now() + 8000;
        while (Date.now() < end && !([...current.items.values()].length && [...current.items.values()].every((x) => x.transcript !== null))) await new Promise((r) => setTimeout(r, 100));
        const turns = [...current.items.entries()].map(([itemId, x]) => ({
          itemId,
          speechMs: x.speechMs,
          transcript: x.transcript,
          tokens: (x.logprobs ?? []).map((l) => ({ token: l.token, p: Math.round(Math.exp(l.logprob) * 1000) / 1000 })),
        }));
        results.push({ fixture: f.id, said: f.text, turns });
      }
      // Live acknowledgement check: delete the last committed audio item, then
      // create a user text item with a client-chosen id.
      const lastItem = results.at(-1)?.turns.at(-1)?.itemId;
      if (lastItem) {
        send({ type: "conversation.item.delete", item_id: lastItem, event_id: "probe_del" });
        await new Promise((r) => setTimeout(r, 1500));
        send({ type: "conversation.item.create", event_id: "probe_create", item: { id: "probe_text_item_1", type: "message", role: "user", content: [{ type: "input_text", text: "probe" }] } });
        await new Promise((r) => setTimeout(r, 1500));
        send({ type: "conversation.item.delete", item_id: "does_not_exist", event_id: "probe_del_missing" });
        await new Promise((r) => setTimeout(r, 1500));
      }
      ws.close();
      resolve({ voice, results, acks: acks.filter((a) => a.type !== "conversation.item.added" || a.itemId === "probe_text_item_1" || a.role === "user").slice(-12) });
    });
  });
}

await mkdir(".smoke/fixtures", { recursive: true });
const out = { startedAt: new Date().toISOString(), runs: [] };
for (let rep = 1; rep <= REPS; rep++) {
  const batch = await Promise.all(["coral", "sage"].map((v) => run(NAME_FIXTURES, v)));
  out.runs.push(...batch.map((b) => ({ rep, ...b })));
}
for (const r of out.runs) {
  console.log(`--- rep ${r.rep} voice ${r.voice}`);
  for (const f of r.results)
    console.log(`${f.fixture}: ${f.turns.map((t) => `${JSON.stringify(t.transcript)} [min ${Math.min(...t.tokens.map((x) => x.p))}, ${t.speechMs}ms]`).join(" | ")}`);
  console.log("acks:", JSON.stringify(r.acks));
}
await writeFile(".smoke/name-probe.json", JSON.stringify(out, null, 2));
console.log("report: .smoke/name-probe.json");

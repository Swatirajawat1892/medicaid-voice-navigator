// Live probe of Realtime semantics the docs leave implicit (TASK-002.2).
// WebSocket transport, SYNTHETIC TTS audio only. Prints event types and
// metadata, never transcript text beyond the synthetic fixture.
// Usage: node --env-file=.env scripts/eval/realtime-probe.mjs
import { readFile } from "node:fs/promises";
import WebSocket from "ws";

const KEY = process.env.OPENAI_API_KEY;
if (!KEY) throw new Error("OPENAI_API_KEY missing");
const RATE = 24000;

function pcmFromWav(buf) {
  let o = 12;
  while (o < buf.length) {
    const id = buf.toString("ascii", o, o + 4);
    const size = buf.readUInt32LE(o + 4);
    if (id === "data") return new Int16Array(buf.buffer.slice(buf.byteOffset + o + 8, buf.byteOffset + o + 8 + size - (size % 2)));
    o += 8 + size;
  }
  throw new Error("no data");
}
const speech = pcmFromWav(await readFile(".smoke/clips/name.wav"));
const silence = (ms) => {
  const a = new Int16Array(Math.round((RATE * ms) / 1000));
  for (let i = 0; i < a.length; i++) a[i] = Math.round((Math.random() * 2 - 1) * 65);
  return a;
};

function session(turnDetection, extraInput = {}) {
  return new Promise((resolve) => {
    const ws = new WebSocket("wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1", { headers: { Authorization: `Bearer ${KEY}` } });
    const events = [];
    const t0 = Date.now();
    const send = (e) => ws.send(JSON.stringify(e));
    const stream = async (pcm) => {
      const chunk = RATE / 10;
      for (let i = 0; i < pcm.length; i += chunk) {
        const s = pcm.subarray(i, i + chunk);
        send({ type: "input_audio_buffer.append", audio: Buffer.from(s.buffer, s.byteOffset, s.byteLength).toString("base64") });
        await new Promise((r) => setTimeout(r, 50));
      }
    };
    ws.on("message", (raw) => {
      const ev = JSON.parse(raw.toString());
      if (/delta$/.test(ev.type)) return;
      const meta =
        ev.type === "session.updated"
          ? JSON.stringify({ td: ev.session?.audio?.input?.turn_detection, nr: ev.session?.audio?.input?.noise_reduction })
          : ev.type === "error"
            ? JSON.stringify({ code: ev.error?.code, msg: ev.error?.message?.slice(0, 120) })
            : ev.item_id
              ? `[${ev.item_id.slice(-6)}]`
              : ev.response
                ? `(${ev.response.status ?? ""} out=${(ev.response.output ?? []).map((o) => o.type + ":" + (o.content ?? []).map((c) => c.transcript ?? c.text ?? "").join("")).join("|")})`
                : "";
      events.push({ t: Date.now() - t0, type: ev.type, meta, ev });
    });
    ws.on("open", () =>
      resolve({
        ws,
        send,
        stream,
        events,
        configure: () =>
          send({
            type: "session.update",
            session: {
              type: "realtime",
              output_modalities: ["text"],
              instructions: "Reply in five words or fewer.",
              audio: {
                input: {
                  format: { type: "audio/pcm", rate: RATE },
                  transcription: { model: "gpt-4o-transcribe", language: "en" },
                  turn_detection: turnDetection,
                  ...extraInput,
                },
              },
            },
          }),
      }),
    );
  });
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const print = (label, events) => {
  console.log(`\n=== ${label}`);
  for (const e of events) console.log(`${String(e.t).padStart(6)} ${e.type} ${e.meta}`);
};

// P1: server_vad, create_response:false, interrupt_response:false, noise_reduction far_field.
{
  const s = await session(
    { type: "server_vad", threshold: 0.75, silence_duration_ms: 700, prefix_padding_ms: 300, create_response: false, interrupt_response: false },
    { noise_reduction: { type: "far_field" } },
  );
  s.configure();
  await wait(1000);
  await s.stream(silence(300));
  await s.stream(speech);
  await s.stream(silence(2500));
  await wait(3000);
  const committed = s.events.find((e) => e.type === "input_audio_buffer.committed");
  // P1b: delete the committed user item, then ask for a response and check the model did not see it.
  if (committed) s.send({ type: "conversation.item.delete", item_id: committed.ev.item_id });
  await wait(800);
  s.send({ type: "response.create", response: { instructions: "If the conversation contains any user message, repeat its words exactly. Otherwise say exactly: NO USER MESSAGE." } });
  await wait(5000);
  print("P1 server_vad create_response=false interrupt_response=false noise_reduction=far_field; then delete item + response.create", s.events);
  s.ws.close();
}

// P2: turn_detection null (push-to-talk): stream speech, commit manually, response.create. Then commit an empty buffer.
{
  const s = await session(null, { noise_reduction: { type: "near_field" } });
  s.configure();
  await wait(1000);
  s.send({ type: "input_audio_buffer.clear" });
  await s.stream(speech);
  s.send({ type: "input_audio_buffer.commit" });
  await wait(2500);
  s.send({ type: "response.create" });
  await wait(4000);
  s.send({ type: "input_audio_buffer.clear" });
  await wait(300);
  s.send({ type: "input_audio_buffer.commit" });
  await wait(1500);
  print("P2 turn_detection=null manual commit + response.create; then empty commit", s.events);
  s.ws.close();
}

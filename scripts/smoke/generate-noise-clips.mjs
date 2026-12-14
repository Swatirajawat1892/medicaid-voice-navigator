// Generates SYNTHETIC background-sound fixtures for TASK-002.2 (input gate).
// Everything is TTS of fictional text or programmatic noise; no recordings of
// real people. "Child-like babble" is a TTS voice instructed to babble: an
// approximation, not a real child. Output: .smoke/clips/*.wav (git-ignored),
// 24 kHz mono 16-bit, so the same files feed the browser fake mic and the
// WebSocket evaluation.
// Usage: node --env-file=.env scripts/smoke/generate-noise-clips.mjs
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import OpenAI from "openai";

const RATE = 24000;
const DIR = ".smoke/clips";
const TODDLER = "You are a toddler babbling happily to yourself across the room, high-pitched, playful, sing-song, not talking to anyone.";
const BACKGROUND = "Casual, relaxed, talking to someone else in the room, not to the listener.";

// gain < 1 simulates distance from the microphone (0.2 ~ -14 dB).
const TTS = {
  babble_raw: { text: "Mumma! Mumma. Mum-mum-mum. Mumma? Ba ba. Mumma!", voice: "shimmer", instructions: TODDLER },
  babble2_raw: { text: "Mama mama. Da-da. Mumma! Ba-ba-ba. Mumma, mumma.", voice: "coral", instructions: TODDLER },
  bgconvo_raw: { text: "Did you remember to call the pharmacy? Not yet, I will do it after lunch.", voice: "echo", instructions: BACKGROUND },
  bgyes_raw: { text: "Yeah, that's right.", voice: "ash", instructions: BACKGROUND },
  tvname_raw: { text: "My name is Johnson, and welcome back to the show.", voice: "verse", instructions: "A television presenter." },
  letsstart: { text: "Let's start.", voice: "alloy" },
  hesitation: { text: "Um...", voice: "alloy" },
};
// Derived mixes: [source, gain] layers, optional offsets in ms.
const MIXES = {
  babble: [["babble_raw", 0.45]],
  babble_far: [["babble_raw", 0.18]],
  babble2: [["babble2_raw", 0.45]],
  bgconvo: [["bgconvo_raw", 0.2]],
  bgyes: [["bgyes_raw", 0.2]],
  tvname: [["tvname_raw", 0.2]],
  name_over_babble: [["name", 1.0, 0], ["babble2_raw", 0.2, 300]],
};

async function exists(p) {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

export function pcmFromWav(buf) {
  let o = 12;
  let rate = null;
  while (o < buf.length) {
    const id = buf.toString("ascii", o, o + 4);
    const size = buf.readUInt32LE(o + 4);
    if (id === "fmt ") rate = buf.readUInt32LE(o + 12);
    if (id === "data") {
      if (rate !== RATE) throw new Error(`unexpected sample rate ${rate}`);
      const len = Math.min(size, buf.length - o - 8);
      return new Int16Array(buf.buffer.slice(buf.byteOffset + o + 8, buf.byteOffset + o + 8 + len - (len % 2)));
    }
    o += 8 + size;
  }
  throw new Error("no data chunk");
}

export function wavFromPcm(pcm) {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length * 2, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(RATE, 24);
  header.writeUInt32LE(RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length * 2, 40);
  return Buffer.concat([header, Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength)]);
}

/** Room noise: low rumble (brown noise) plus random clatter, ~3 s. No speech. */
function roomNoise(ms = 3000) {
  const n = Math.round((RATE * ms) / 1000);
  const out = new Int16Array(n);
  let brown = 0;
  for (let i = 0; i < n; i++) {
    brown = (brown + (Math.random() * 2 - 1) * 0.02) * 0.995;
    out[i] = Math.round(brown * 6000);
  }
  for (let k = 0; k < 6; k++) {
    const at = Math.floor(Math.random() * (n - 2400));
    for (let j = 0; j < 2400; j++) out[at + j] = Math.max(-32768, Math.min(32767, out[at + j] + Math.round((Math.random() * 2 - 1) * 9000 * Math.exp(-j / 300))));
  }
  return out;
}

await mkdir(DIR, { recursive: true });
const client = process.env.OPENAI_API_KEY ? new OpenAI() : null;
for (const [name, spec] of Object.entries(TTS)) {
  const path = `${DIR}/${name}.wav`;
  if (await exists(path)) {
    console.log(`clip ${name}: cached`);
    continue;
  }
  if (!client) throw new Error("OPENAI_API_KEY missing");
  const res = await client.audio.speech.create({
    model: "gpt-4o-mini-tts",
    voice: spec.voice,
    input: spec.text,
    response_format: "wav",
    ...(spec.instructions ? { instructions: spec.instructions } : {}),
  });
  await writeFile(path, Buffer.from(await res.arrayBuffer()));
  console.log(`clip ${name}: ok`);
}
if (!(await exists(`${DIR}/noise.wav`))) {
  await writeFile(`${DIR}/noise.wav`, wavFromPcm(roomNoise()));
  console.log("clip noise: ok");
}
for (const [name, layers] of Object.entries(MIXES)) {
  const sources = await Promise.all(layers.map(async ([src]) => pcmFromWav(await readFile(`${DIR}/${src}.wav`))));
  const offsets = layers.map(([, , off]) => Math.round(((off ?? 0) * RATE) / 1000));
  const len = Math.max(...sources.map((s, i) => s.length + offsets[i]));
  const out = new Int16Array(len);
  sources.forEach((s, i) => {
    const gain = layers[i][1];
    for (let j = 0; j < s.length; j++) out[j + offsets[i]] = Math.max(-32768, Math.min(32767, out[j + offsets[i]] + Math.round(s[j] * gain)));
  });
  await writeFile(`${DIR}/${name}.wav`, wavFromPcm(out));
  console.log(`mix ${name}: ok`);
}

// Generates SYNTHETIC speech clips (fictional text) used as the fake
// microphone in the browser smoke test. Output: .smoke/clips/*.wav (git-ignored).
// Usage: node --env-file=.env scripts/smoke/generate-clips.mjs
import { mkdir, writeFile } from "node:fs/promises";
import OpenAI from "openai";

const CLIPS = {
  name: "Hi there. My first name is Maria.",
  bargein: "Wait, sorry, hold on a second.",
  goahead: "Okay, sorry about that. Please go ahead and repeat it.",
  yes: "Yes, that's correct.",
  no: "No, that's not right.",
};

if (!process.env.OPENAI_API_KEY) throw new Error("OPENAI_API_KEY missing");
const client = new OpenAI();
await mkdir(".smoke/clips", { recursive: true });
for (const [name, input] of Object.entries(CLIPS)) {
  try {
    await import("node:fs/promises").then((fs) => fs.access(`.smoke/clips/${name}.wav`));
    console.log(`clip ${name}: cached`);
    continue;
  } catch {
    /* generate */
  }
  const res = await client.audio.speech.create({ model: "gpt-4o-mini-tts", voice: "alloy", input, response_format: "wav" });
  await writeFile(`.smoke/clips/${name}.wav`, Buffer.from(await res.arrayBuffer()));
  console.log(`clip ${name}: ok`);
}

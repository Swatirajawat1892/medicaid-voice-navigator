// Generates SYNTHETIC speech clips (fictional text) used as the fake
// microphone in the browser smoke test. Output: .smoke/clips/*.wav (git-ignored).
// Usage: node --env-file=.env scripts/smoke/generate-clips.mjs
import { mkdir, writeFile } from "node:fs/promises";
import OpenAI from "openai";
import { openPaidRun } from "../../src/cost/budget.ts";

const paid = openPaidRun({ script: "generate-clips", scenarios: [{ id: "clips", title: "speech clips for the synthetic caller", calls: 0, minutes: 0.1 }] });

const CLIPS = {
  name: "Hi there. My first name is Maria.",
  bargein: "Wait, sorry, hold on a second.",
  goahead: "Okay, sorry about that. Please go ahead and repeat it.",
  yes: "Yes, that's correct.",
  no: "No, that's not right.",
  // TASK-002.2 phantom-name scenarios and a child-babble noise fixture.
  intro: "Great. Now let's start.",
  ready: "I'm ready.",
  toddler: { input: "Ba ba ba! Da, da-da. Goo goo ga. Mmm, ba!", voice: "sage", instructions: "You are a playful toddler babbling nonsense syllables, not real words, with a high, sing-song voice." },
  babblesrc: "The children were playing in the garden and laughing all afternoon long.",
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
  const spec = typeof input === "string" ? { input, voice: "alloy" } : input;
  paid.tts(spec.input);
  const res = await client.audio.speech.create({ model: "gpt-4o-mini-tts", response_format: "wav", ...spec });
  await writeFile(`.smoke/clips/${name}.wav`, Buffer.from(await res.arrayBuffer()));
  console.log(`clip ${name}: ok`);
}

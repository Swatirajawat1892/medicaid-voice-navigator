import { readFileSync } from "node:fs";
import vm from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { describeAudioConfig, type VoiceConfig } from "@/integrations/realtime/session-config";
import { ApplicationConversation } from "@/core/voice/conversation";
import { ApplicationBackend } from "@/integrations/realtime/application-backend";
import { VoiceSessionController } from "@/integrations/realtime/voice-session-controller";
import { commandIdFor } from "@/server/applications/voice-port";
import { ohioMedicaidRegistry as reg } from "@forms/ohio-medicaid/2025-11";
import { spokenChoices } from "@forms/ohio-medicaid/2025-11/voice";
import { memoryApplication, testContext } from "./talk";

/** TASK-003D.2. What stops the assistant, on a simulated clock. Only the provider's events are simulated. SYNTHETIC data. */
beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); });
afterEach(() => { vi.useRealTimers(); });

async function call(interruption: "controlled" | "provider" = "controlled") {
  const app = memoryApplication();
  let clock = 0;
  const conversation = await ApplicationConversation.open({ registry: reg, port: app.port, phrases: spokenChoices, context: testContext, record: (e) => c.record(e), commandId: (a) => commandIdFor("binding", a) });
  const sent: Record<string, unknown>[] = [];
  const c: VoiceSessionController = new VoiceSessionController({ backend: new ApplicationBackend({ conversation, onAccessEnded: () => undefined, record: () => undefined }), send: (e) => sent.push(e), clock: () => clock, gate: "guarded", transcriptWaitMs: 2500, interruption });
  const ev = async (e: Record<string, unknown>) => { await c.handle(e as { type: string }); await c.idle(); };
  const pass = async (ms: number) => { for (let i = 0; i < ms; i += 50) { clock += 50; await vi.advanceTimersByTimeAsync(50); } await c.idle(); };
  let n = 0;
  const requests = () => sent.filter((e) => e.type === "response.create").map((e) => (e.response as { instructions: string }).instructions.split("\nNOW: ")[1]!);
  const cleared = () => sent.filter((e) => e.type === "output_audio_buffer.clear").length;
  const line = () => /exactly: "([^"]+)"/.exec(requests().at(-1)!)![1]!;
  const self = {
    app, c, conversation, sent, requests, cleared, line, pass, ev,
    /** The reply is generated at once and starts to play; `stops` ends it. */
    begins: async (text = line()) => {
      const id = `r${++n}`;
      await ev({ type: "response.created", response: { id } });
      await ev({ type: "output_audio_buffer.started", response_id: id });
      await ev({ type: "response.done", response: { id, status: "completed", output: [{ type: "message", content: [{ type: "output_audio", transcript: text }] }] } });
      return id;
    },
    stops: (id: string) => ev({ type: "output_audio_buffer.stopped", response_id: id }),
    providerCleared: (id: string) => ev({ type: "output_audio_buffer.cleared", response_id: id }),
    tool: async (name: string, args: unknown) => { const id = `r${++n}`; await ev({ type: "response.created", response: { id } }); await ev({ type: "response.done", response: { id, status: "completed", output: [{ type: "function_call", name, call_id: `f${n}`, arguments: JSON.stringify(args), status: "completed" }] } }); },
    speechStarts: () => ev({ type: "input_audio_buffer.speech_started", audio_start_ms: clock }),
    /** The provider notices the end after 500 ms of silence, and transcribes it. */
    speechEnds: async (text: string, p = 0.95) => {
      await pass(500);
      const item = `i${++n}`;
      await ev({ type: "input_audio_buffer.speech_stopped", audio_end_ms: clock });
      await ev({ type: "input_audio_buffer.committed", item_id: item });
      await pass(400);
      await ev({ type: "conversation.item.input_audio_transcription.completed", item_id: item, transcript: text, logprobs: [{ token: text, logprob: Math.log(p) }] });
    },
    sound: async (ms: number, text: string, p = 0.95) => { await self.speechStarts(); await pass(ms); await self.speechEnds(text, p); },
  };
  c.requestGreeting();
  await c.idle();
  return self;
}
type Call = Awaited<ReturnType<typeof call>>;
/** A helper's role, pending, with its read-back playing. */
async function readingBack(t: Call) {
  await t.stops(await t.begins(`Welcome. ${t.line()}`));
  await t.sound(1000, "I'm helping someone.");
  await t.tool("propose_answer", { value: "helper" });
  return t.begins();
}
const role = (t: Call) => t.app.answer("parties.respondent_role");

describe("the assistant is cut off", () => {
  it("by noise that got through: the same sentence comes again, up to three times, and nothing is confirmed", async () => {
    const t = await call();
    let id = await readingBack(t);
    for (let i = 0; i < 4; i++) {
      const n = t.requests().length;
      await t.speechStarts();
      await t.providerCleared(id); // at the first sound, whatever the settings say
      await t.pass(800);
      await t.speechEnds("", 0.5);
      expect(t.requests().length - n).toBe(i < 3 ? 1 : 0);
      if (i < 3) {
        expect(t.requests().at(-1)).toContain("Let me say that again. I have Someone helping. Is that right?");
        id = await t.begins();
      }
    }
    expect(role(t)).toMatchObject({ confirmed: null, candidate: { value: "helper" } });
    expect(t.c.timeline.filter((e) => e.kind === "interruption").map((e) => e.reason)).toEqual(Array(4).fill("speech_detected"));
  });
  it("without the page's filter it is said again once, as before", async () => {
    const t = await call("provider");
    let id = await readingBack(t);
    const asked: number[] = [];
    for (let i = 0; i < 2; i++) {
      const n = t.requests().length;
      await t.speechStarts();
      await t.providerCleared(id);
      await t.speechEnds("", 0.5);
      asked.push(t.requests().length - n);
      if (i === 0) id = await t.begins();
    }
    expect(asked).toEqual([1, 0]);
  });
  it("by the talk button, at once; a press while it is silent does nothing", async () => {
    const t = await call();
    const id = await readingBack(t);
    t.c.interruptNow();
    expect(t.cleared()).toBe(1);
    expect(t.c.timeline.at(-1)).toMatchObject({ kind: "interruption", reason: "push_to_talk" });
    await t.providerCleared(id);
    t.c.interruptNow();
    expect(t.cleared()).toBe(1);
    await t.sound(500, "Yes.");
    expect(role(t).confirmed).toBeNull(); // the read-back was not heard to the end
  });
  it("the diagnostics of every turn say whether it overlapped and interrupted, how long it was, and what was decided", async () => {
    const t = await call();
    const id = await readingBack(t);
    await t.speechStarts();
    await t.providerCleared(id);
    await t.pass(700);
    await t.speechEnds("", 0.5);
    expect(t.c.inputTurns({ all: true }).at(-1)).toMatchObject({ decision: "rejected", overlappedAssistant: true, interruptedAssistant: true, speechMs: 1200 });
  });
});

describe("changes on screen", () => {
  const edit = (t: Call, fieldId: string, as = "deferred") => t.app.onScreen({ type: "set_aside", address: { fieldId, recordId: null }, as: as as "deferred" });
  const notices = (t: Call) => t.c.timeline.filter((e) => e.kind === "application_change_notice").map((e) => e.status);
  it("a notice without a change, or for a revision that voice made, does nothing", async () => {
    const t = await call();
    await readingBack(t);
    const n = t.requests().length;
    await t.c.applicationChanged();
    await t.c.applicationChanged();
    await t.pass(3000);
    expect([t.cleared(), t.requests().length, notices(t)]).toEqual([0, n, ["none", "none"]]);
    expect(t.c.timeline.filter((e) => e.kind === "revision").map((e) => e.origin)).toEqual(["voice"]);
  });
  it("another question answered on screen: no interruption and no announcement", async () => {
    const t = await call();
    const id = await t.begins(`Welcome. ${t.line()}`);
    const n = t.requests().length;
    edit(t, "applicant.phone");
    await t.c.applicationChanged();
    await t.pass(3000);
    expect([t.cleared(), t.requests().length, notices(t)]).toEqual([0, n, ["quiet"]]);
    await t.stops(id);
    await t.sound(1000, "I'm helping someone.");
    await t.tool("propose_answer", { value: "helper" });
    expect(role(t).candidate?.value).toBe("helper"); // what was said still counts
    expect(t.c.timeline.filter((e) => e.kind === "revision").map((e) => e.origin)).toEqual(["screen", "voice"]);
  });
  it("the current question answered on screen: stopped once, and after the last quick edit the next open question is asked, once", async () => {
    const t = await call();
    const id = await t.begins(`Welcome. ${t.line()}`);
    const n = t.requests().length;
    for (const f of ["parties.respondent_role", "parties.contact_is_person_1", "applicant.first_name", "applicant.middle_name"]) {
      edit(t, f);
      await t.c.applicationChanged();
      if (f === "parties.respondent_role") await t.providerCleared(id);
      await t.pass(700);
    }
    expect([t.cleared(), t.requests().length]).toEqual([1, n]);
    await t.pass(2000);
    expect(t.requests()).toHaveLength(n + 1);
    expect(t.requests().at(-1)).toContain("last name");
    expect(t.requests().at(-1)).not.toMatch(/see the change|changed on screen/);
  });
});

describe("the page's microphone filter", () => {
  const RATE = 24_000;
  type Gate = { process(i: Float32Array | null, o: Float32Array): void; setSpeaking(on: boolean): void; setForced(on: boolean): void; open: boolean; events: { kind: string; reason?: string }[] };
  const load = () => { const m = { exports: {} as { SpeechGate: new (rate: number) => Gate } }; vm.runInNewContext(readFileSync("public/speech-gate.js", "utf8"), { module: m }); return new m.exports.SpeechGate(RATE); };
  const samples = (ms: number, f: (t: number) => number) => Float32Array.from({ length: Math.round((ms / 1000) * RATE) }, (_, i) => f(i / RATE));
  let seed = 1;
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const room = (ms: number) => samples(ms, () => 0.002 * noise());
  /** A vowel-like sound: a 150 Hz tone with overtones. */
  const voice = (ms: number, level = 0.2) => samples(ms, (t) => level * (Math.sin(2 * Math.PI * 150 * t) + 0.5 * Math.sin(2 * Math.PI * 300 * t) + 0.3 * Math.sin(2 * Math.PI * 450 * t)) / 1.8);
  const cough = (ms: number) => samples(ms, (t) => 0.5 * noise() * Math.exp(-6 * t));
  const level = (x: Float32Array) => Math.sqrt(x.reduce((a, v) => a + v * v, 0) / x.length);
  const run = (g: Gate, ...parts: Float32Array[]) => { const out: number[] = []; for (const p of parts) for (let i = 0; i + 120 <= p.length; i += 120) { const o = new Float32Array(120); g.process(p.subarray(i, i + 120), o); out.push(...o); } return Float32Array.from(out); };
  const speaking = () => { const g = load(); run(g, room(500)); g.setSpeaking(true); run(g, room(300)); return g; };

  it("while the assistant is silent everything passes unchanged and without delay", () => {
    const g = load();
    const x = voice(300);
    expect(Array.from(run(g, x))).toEqual(Array.from(x.subarray(0, Math.floor(x.length / 120) * 120)));
  });
  it("while it speaks, coughs, clicks and a single short word do not reach the connection", () => {
    for (const x of [cough(250), samples(20, () => 0.4), voice(250)]) {
      const g = speaking();
      expect(level(run(g, x, room(1300), x, room(1300)))).toBe(0);
      expect(g.open).toBe(false);
      expect(g.events.map((e) => e.kind)).toContain("sound_held");
    }
  });
  it("a long cough is still held; a short phrase over the assistant now passes (manual call of 2026-12-22)", () => {
    const coughing = speaking();
    expect(level(run(coughing, cough(800), room(1300)))).toBe(0);
    expect(coughing.open).toBe(false);
    const talking = speaking();
    run(talking, voice(350), room(100));
    expect(talking.open).toBe(true);
    expect(talking.events).toContainEqual(expect.objectContaining({ kind: "speech_passed", reason: "sustained_speech" }));
  });
  it("two short words right after each other, such as \"no, no\", do pass", () => {
    const g = speaking();
    run(g, voice(250), room(200), voice(250));
    expect(g.open).toBe(true);
  });
  it("speech that goes on passes, from its beginning", () => {
    const g = speaking();
    const out = run(g, voice(1500), room(2500));
    expect(g.events).toContainEqual(expect.objectContaining({ kind: "speech_passed", reason: "sustained_speech" }));
    // Nothing of the 1500 ms is missing, although the first part was held back.
    const loud = out.filter((v) => Math.abs(v) > 0.02).length / RATE * 1000;
    expect(loud).toBeGreaterThan(1150);
    // Held until it is clearly speech (VOICED_MS, 280 ms of voiced sound), then passed on from its beginning.
    expect(level(out.subarray(0, RATE * 0.25))).toBe(0);
  });
  it("a short yes into the last words is passed on when the assistant has finished", () => {
    const g = speaking();
    expect(level(run(g, voice(250), room(200)))).toBe(0);
    g.setSpeaking(false);
    expect(level(run(g, room(1200)))).toBeGreaterThan(0.02);
    expect(g.events).toContainEqual(expect.objectContaining({ reason: "closing_words" }));
  });
  it("a short sound long before the end is not passed on later", () => {
    const g = speaking();
    run(g, voice(250), room(2000));
    g.setSpeaking(false);
    expect(level(run(g, room(1200)))).toBeLessThan(0.005);
  });
  it("somebody who is already speaking when the assistant begins is not cut off", () => {
    const g = load();
    run(g, room(300), voice(400));
    g.setSpeaking(true);
    expect(level(run(g, voice(400)))).toBeGreaterThan(0.05);
  });
  it("the talk button lets everything through", () => {
    const g = speaking();
    g.setForced(true);
    expect(level(run(g, voice(200)))).toBeGreaterThan(0.05);
  });
});

describe("configuration", () => {
  const config: VoiceConfig = { model: "gpt-realtime-2.1", voice: "marin", transcriptionModel: "gpt-4o-transcribe", turnDetection: "server_vad" };
  it("the filter is on by default for saved applications and can be switched off", () => {
    expect([describeAudioConfig(config).interruption, describeAudioConfig({ ...config, interruption: "provider" }).interruption]).toEqual(["controlled", "provider"]);
  });
});

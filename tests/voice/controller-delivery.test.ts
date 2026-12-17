import { describe, expect, it } from "vitest";
import { ApplicationConversation } from "@/core/voice/conversation";
import { ApplicationBackend } from "@/integrations/realtime/application-backend";
import { VoiceSessionController } from "@/integrations/realtime/voice-session-controller";
import { commandIdFor } from "@/server/applications/voice-port";
import { ohioMedicaidRegistry as reg } from "@forms/ohio-medicaid/2025-11";
import { spokenChoices } from "@forms/ohio-medicaid/2025-11/voice";
import { memoryApplication, testContext } from "./talk";

/** TASK-003D.1. Question delivery through the real session controller; only the provider's events are simulated. SYNTHETIC data. */
async function call(app = memoryApplication()) {
  const conversation = await ApplicationConversation.open({ registry: reg, port: app.port, phrases: spokenChoices, context: testContext, record: (e) => c.record(e), commandId: (a) => commandIdFor("binding", a) });
  const sent: Record<string, unknown>[] = [];
  let clock = 0;
  const c: VoiceSessionController = new VoiceSessionController({ backend: new ApplicationBackend({ conversation, onAccessEnded: () => undefined, record: () => undefined }), send: (e) => sent.push(e), clock: () => (clock += 10), gate: "guarded", transcriptWaitMs: 60 });
  const ev = async (e: Record<string, unknown>) => { await c.handle(e as { type: string }); await c.idle(); };
  const requests = () => sent.filter((e) => e.type === "response.create").map((e) => e.response as { instructions: string; input?: unknown[]; tool_choice: unknown });
  const now = () => requests().at(-1)!.instructions.split("\nNOW: ")[1]!;
  let n = 0;
  const self = {
    c, app, conversation, sent, requests, now, ev,
    line: () => /"([^"]+)"/.exec(now())![1]!,
    replies: async (text: string | null, o: { tool?: [string, unknown]; status?: string; heard?: "stopped" | "cleared" } = {}) => {
      const id = `r${++n}`;
      await ev({ type: "response.created", response: { id } });
      if (text) await ev({ type: "output_audio_buffer.started", response_id: id });
      const output = [...(text ? [{ type: "message", content: [{ type: "output_audio", transcript: text }] }] : []), ...(o.tool ? [{ type: "function_call", name: o.tool[0], call_id: `f${n}`, arguments: JSON.stringify(o.tool[1]), status: "completed" }] : [])];
      await ev({ type: "response.done", response: { id, status: o.status ?? "completed", output } });
      if (text) await ev({ type: `output_audio_buffer.${o.heard ?? "stopped"}`, response_id: id });
    },
    says: async (text: string, p = 0.95) => {
      const item = `i${++n}`;
      await ev({ type: "input_audio_buffer.speech_started", audio_start_ms: n * 1000 });
      await ev({ type: "input_audio_buffer.speech_stopped", audio_end_ms: n * 1000 + 900 });
      await ev({ type: "input_audio_buffer.committed", item_id: item });
      await ev({ type: "conversation.item.input_audio_transcription.completed", item_id: item, transcript: text, logprobs: [{ token: text, logprob: Math.log(p) }] });
    },
    yesTo: async (said: string) => { await self.replies(self.line()); await self.says(said); await self.replies(self.line()); await self.says("Yes, that's correct."); },
  };
  c.requestGreeting();
  await c.idle();
  return self;
}
type Call = Awaited<ReturnType<typeof call>>;
/** The owner's call up to "yes" after Emily's read-back. */
async function emily(): Promise<Call> {
  const t = await call();
  await t.replies(`Welcome. ${/exactly: "([^"]+)"/.exec(t.now())![1]!}`);
  await t.says("I'm helping someone.");
  await t.replies(null, { tool: ["propose_answer", { value: "helper" }] });
  await t.replies(t.line());
  await t.says("Yes, that's correct.");
  await t.yesTo("No.");
  await t.yesTo("No.");
  await t.replies(t.line());
  await t.says("Emily.");
  await t.replies(null, { tool: ["propose_answer", { value: "Emily" }] });
  await t.replies(t.line());
  await t.says("Yes, that's correct.");
  return t;
}
const FILLER = "Got it, thanks for confirming. Let me think about the next step with Emily's info.";
const QUESTION = "What is Emily's middle name, if any?";

describe("the next question reaches the user", () => {
  it("one reply confirms and asks; nothing more is requested after it", async () => {
    const t = await emily();
    expect(t.conversation.revision).toBe(8);
    expect(t.now()).toContain(QUESTION);
    expect(t.requests().at(-1)).toMatchObject({ input: [], tool_choice: "none" });
    const n = t.requests().length;
    await t.replies(t.line());
    expect(t.requests()).toHaveLength(n);
  });
  it("filler: the question follows at once, without the user having to ask, and only one time", async () => {
    const t = await emily();
    const n = t.requests().length;
    await t.replies(FILLER);
    expect(t.requests()).toHaveLength(n + 1);
    expect(t.now()).toBe(`Say exactly: "${QUESTION}" Then stop and wait.`);
    await t.replies("I'm ready for the next question whenever it appears on your screen.");
    await t.c.idle();
    expect(t.requests()).toHaveLength(n + 1);
    expect(t.conversation.snapshot().delivery).toBe("failed");
    expect(t.c.timeline.filter((e) => e.kind === "reply_incomplete")).toHaveLength(1);
    const { revision } = t.conversation;
    await t.says("What's the next question?");
    expect(t.now()).toBe(`Say exactly: "Sure. ${QUESTION}" Then stop and wait.`);
    expect([t.conversation.revision, t.conversation.snapshot().delivery]).toEqual([revision, "ok"]);
  });
  it.each(["failed", "incomplete"])("a reply that is %s without speech is replaced once", async (status) => {
    const t = await emily();
    const n = t.requests().length;
    await t.replies(null, { status });
    expect(t.requests()).toHaveLength(n + 1);
    expect(t.now()).toContain(QUESTION);
    await t.replies(null, { status });
    expect(t.requests()).toHaveLength(n + 1);
  });
  it("the user answers while the repeat is being prepared: their words win and no further reply follows", async () => {
    const t = await emily();
    await t.replies(FILLER);
    const n = t.requests().length;
    await t.says("She doesn't have one.");
    await t.replies(QUESTION, { heard: "cleared", status: "cancelled" });
    expect(t.requests()).toHaveLength(n + 1);
    await t.replies(t.line());
    expect(t.requests()).toHaveLength(n + 1);
  });
  it("speech that begins while a reply is prepared gets one reply, not two", async () => {
    const t = await call();
    await t.replies(`Welcome. ${/exactly: "([^"]+)"/.exec(t.now())![1]!}`);
    await t.says("I'm helping someone.");
    await t.replies(null, { tool: ["propose_answer", { value: "helper" }] });
    await t.replies(t.line());
    // The yes is being saved when the user starts to speak again.
    const execute = t.app.port.execute;
    t.app.port.execute = async (...a) => {
      t.app.port.execute = execute;
      const r = await execute(...a);
      void t.c.handle({ type: "input_audio_buffer.speech_started", audio_start_ms: 90_000 });
      return r;
    };
    const n = t.requests().length;
    await t.says("Yes, that's correct.");
    expect(t.c.timeline.some((e) => e.kind === "response_withheld")).toBe(true);
    expect(t.requests()).toHaveLength(n);
    await t.ev({ type: "input_audio_buffer.speech_stopped", audio_end_ms: 91_000 });
    await t.ev({ type: "input_audio_buffer.committed", item_id: "more" });
    await t.ev({ type: "conversation.item.input_audio_transcription.completed", item_id: "more", transcript: "Can you repeat that?", logprobs: [{ token: "x", logprob: -0.01 }] });
    expect(t.requests()).toHaveLength(n + 1);
    await t.replies(/exactly: "([^"]+)"/.exec(t.now())![1]!);
    expect(t.requests()).toHaveLength(n + 1);
  });
  it("noise that cuts the question off: it is said again, and nothing was answered", async () => {
    const t = await emily();
    const { revision } = t.conversation;
    await t.ev({ type: "response.created", response: { id: "cut" } });
    await t.ev({ type: "output_audio_buffer.started", response_id: "cut" });
    await t.ev({ type: "response.done", response: { id: "cut", status: "completed", output: [{ type: "message", content: [{ type: "output_audio", transcript: t.line() }] }] } });
    const n = t.requests().length;
    await t.ev({ type: "input_audio_buffer.speech_started", audio_start_ms: 1 });
    await t.ev({ type: "output_audio_buffer.cleared", response_id: "cut" });
    await t.ev({ type: "input_audio_buffer.speech_stopped", audio_end_ms: 900 });
    await t.ev({ type: "input_audio_buffer.committed", item_id: "noise" });
    await t.ev({ type: "conversation.item.input_audio_transcription.completed", item_id: "noise", transcript: "ba ba ba", logprobs: [{ token: "ba", logprob: -0.01 }] });
    expect(t.requests()).toHaveLength(n + 1);
    expect(t.now()).toBe(`Say exactly: "Let me say that again. ${QUESTION}" Then stop and wait.`);
    expect(t.conversation.revision).toBe(revision);
  });
  it("a tool call with a few words before it is not an omission", async () => {
    const t = await call();
    await t.replies(`Welcome. ${/exactly: "([^"]+)"/.exec(t.now())![1]!}`);
    await t.says("I'm helping someone.");
    const n = t.requests().length;
    await t.replies("Let me note that.", { tool: ["propose_answer", { value: "helper" }] });
    expect(t.requests()).toHaveLength(n + 1);
    await t.replies(t.line());
    expect(t.requests()).toHaveLength(n + 1);
  });
});

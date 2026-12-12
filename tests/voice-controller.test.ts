import { describe, expect, it } from "vitest";
import { createExecutor } from "@/core/harness/executor";
import { InMemoryApplicationStateRepository } from "@/core/state/in-memory-repository";
import type { TrustedScope } from "@/core/state/types";
import { VoiceSessionController } from "@/integrations/realtime/voice-session-controller";
import { FIRST_NAME } from "./helpers";

const scope: TrustedScope = { sessionId: "vs_1", applicationId: "app_vs_1", actorId: "demo-actor", channel: "voice" };

async function harness() {
  const repo = new InMemoryApplicationStateRepository();
  await repo.createSession(scope, [FIRST_NAME]);
  let n = 0;
  const execute = createExecutor({ repo, newProposalId: () => `prop_${++n}` });
  const sent: Record<string, unknown>[] = [];
  let t = 0;
  const c = new VoiceSessionController({ scope, repo, execute, send: (e) => sent.push(e), clock: () => (t += 10), transcriptWaitMs: 60 });
  const ev = async (e: Record<string, unknown>) => {
    await c.handle(e as { type: string });
    await c.idle();
  };
  /** A finalized user turn with its transcript. */
  const userSays = async (itemId: string, transcript: string) => {
    await ev({ type: "input_audio_buffer.committed", item_id: itemId });
    await ev({ type: "conversation.item.input_audio_transcription.completed", item_id: itemId, transcript });
  };
  const fnCall = (name: string, args: unknown, callId: string, status = "completed") => ({
    type: "function_call",
    name,
    arguments: JSON.stringify(args),
    call_id: callId,
    status,
  });
  const say = (transcript: string) => ({ type: "message", role: "assistant", content: [{ type: "output_audio", transcript }] });
  const done = (id: string, output: unknown[], status = "completed", reason?: string) =>
    ev({ type: "response.done", response: { id, status, output, ...(reason ? { status_details: { reason } } : {}) } });
  const state = async () => (await repo.getState(scope.sessionId))!;
  const outputs = () =>
    sent
      .filter((e) => e.type === "conversation.item.create")
      .map((e) => JSON.parse((e.item as { output: string }).output) as Record<string, unknown>);
  const responseCreates = () => sent.filter((e) => e.type === "response.create").length;
  return { c, ev, userSays, fnCall, say, done, state, outputs, responseCreates, repo };
}

const propose = (v: number, value = "Maria") => ({ expectedVersion: v, answers: [{ fieldId: FIRST_NAME, value }] });
const confirm = (v: number, proposalId: string) => ({ expectedVersion: v, confirmations: [{ proposalId, fieldId: FIRST_NAME }] });

/** User says a name; model proposes; read-back plays out fully. */
async function proposeAndReadBack(h: Awaited<ReturnType<typeof harness>>) {
  await h.ev({ type: "input_audio_buffer.speech_started" });
  await h.ev({ type: "input_audio_buffer.speech_stopped" });
  await h.ev({ type: "input_audio_buffer.committed", item_id: "u1" });
  await h.ev({ type: "response.created", response: { id: "r1" } });
  await h.ev({ type: "output_audio_buffer.started", response_id: "r1" });
  await h.done("r1", [h.say("Got it."), h.fnCall("propose_answers", propose(0), "call_p")]);
  await h.ev({ type: "response.created", response: { id: "r2" } }); // read-back response, appended to the same buffer
  await h.done("r2", [h.say("I have your first name as Maria. Is that right?")]);
}

describe("VoiceSessionController", () => {
  it("does not execute on argument deltas or arguments.done; only at response.done", async () => {
    const h = await harness();
    await h.ev({ type: "input_audio_buffer.committed", item_id: "u1" });
    await h.ev({ type: "response.created", response: { id: "r1" } });
    await h.ev({ type: "response.function_call_arguments.delta", response_id: "r1", call_id: "c1", delta: '{"expectedVersion":0,' });
    await h.ev({ type: "response.function_call_arguments.done", response_id: "r1", call_id: "c1", name: "propose_answers", arguments: JSON.stringify(propose(0)) });
    expect((await h.state()).version).toBe(0);
    expect(h.outputs()).toHaveLength(0);
    await h.done("r1", [h.fnCall("propose_answers", propose(0), "c1")]);
    expect((await h.state()).version).toBe(1);
    expect(h.outputs()[0]).toMatchObject({ ok: true, tool: "propose_answers" });
    expect(h.responseCreates()).toBe(1);
  });

  it("full flow: propose, read-back delivered, explicit reply, confirm", async () => {
    const h = await harness();
    await proposeAndReadBack(h);
    await h.ev({ type: "output_audio_buffer.stopped", response_id: "r1" });
    expect((await h.state()).answers[FIRST_NAME]!.proposed!.presentation).toBe("delivered");
    await h.ev({ type: "input_audio_buffer.speech_started" });
    await h.userSays("u2", "Yes, that's correct.");
    await h.ev({ type: "response.created", response: { id: "r3" } });
    await h.done("r3", [h.fnCall("confirm_answers", confirm(1, "prop_1"), "call_c")]);
    const s = await h.state();
    expect(s.answers[FIRST_NAME]).toMatchObject({ status: "confirmed", confirmed: { value: "Maria", proposalId: "prop_1" } });
    expect(s.version).toBe(2);
  });

  it("barge-in during the read-back fences confirmation (no false confirm)", async () => {
    const h = await harness();
    await proposeAndReadBack(h);
    await h.ev({ type: "input_audio_buffer.speech_started" }); // user talks over "Did I get that right?"
    // Observed in the live smoke test: one buffer spans r1 and r2, and the
    // cleared event carries the response ID that started the buffer (r1).
    await h.ev({ type: "output_audio_buffer.cleared", response_id: "r1" });
    await h.userSays("u2", "Yes.");
    await h.ev({ type: "response.created", response: { id: "r3" } });
    await h.done("r3", [h.fnCall("confirm_answers", confirm(1, "prop_1"), "call_c")]);
    expect(h.outputs().at(-1)).toMatchObject({ ok: false, code: "CONFIRMATION_PROMPT_INTERRUPTED" });
    expect((await h.state()).answers[FIRST_NAME]!.status).toBe("proposed");
  });

  it("a stopped event after a cleared one does not re-validate the interrupted read-back", async () => {
    const h = await harness();
    await proposeAndReadBack(h);
    await h.ev({ type: "output_audio_buffer.cleared", response_id: "r1" });
    await h.ev({ type: "output_audio_buffer.stopped", response_id: "r1" });
    expect((await h.state()).answers[FIRST_NAME]!.proposed!.presentation).toBe("interrupted");
  });

  it("calls in a cancelled response are not applied and do not trigger a new response", async () => {
    const h = await harness();
    await h.ev({ type: "input_audio_buffer.committed", item_id: "u1" });
    await h.ev({ type: "response.created", response: { id: "r1" } });
    await h.ev({ type: "input_audio_buffer.speech_started" });
    await h.done("r1", [h.fnCall("propose_answers", propose(0), "call_p", "incomplete")], "cancelled", "turn_detected");
    expect((await h.state()).version).toBe(0);
    expect(h.outputs()[0]).toMatchObject({ ok: false, code: "RESPONSE_CANCELLED" });
    expect(h.responseCreates()).toBe(0);
    const events = await h.repo.listEvents(scope.sessionId, 10);
    expect(events.at(-1)).toMatchObject({ outcome: "rejected", code: "RESPONSE_CANCELLED", toolCallId: "call_p" });
  });

  it("a confirm from a response superseded by new user speech is rejected as stale", async () => {
    const h = await harness();
    await proposeAndReadBack(h);
    await h.ev({ type: "output_audio_buffer.stopped", response_id: "r1" });
    await h.userSays("u2", "Yes.");
    await h.ev({ type: "response.created", response: { id: "r3" } });
    await h.ev({ type: "input_audio_buffer.speech_started" }); // "yes... wait, no"
    await h.done("r3", [h.fnCall("confirm_answers", confirm(1, "prop_1"), "call_c")]);
    expect(h.outputs().at(-1)).toMatchObject({ ok: false, code: "STALE_TURN" });
    expect((await h.state()).answers[FIRST_NAME]!.status).toBe("proposed");
    expect(h.responseCreates()).toBe(1); // only after r1's propose; none after the stale call
  });

  it("a fully played response that does not read the value back does not count as a read-back", async () => {
    const h = await harness();
    await h.ev({ type: "input_audio_buffer.committed", item_id: "u1" });
    await h.ev({ type: "response.created", response: { id: "r1" } });
    await h.done("r1", [h.fnCall("propose_answers", propose(0), "call_p")]);
    await h.ev({ type: "response.created", response: { id: "r2" } });
    await h.ev({ type: "output_audio_buffer.started", response_id: "r2" });
    await h.done("r2", [h.say("Sure, take your time.")]);
    await h.ev({ type: "output_audio_buffer.stopped", response_id: "r2" });
    expect((await h.state()).answers[FIRST_NAME]!.proposed!.presentation).toBe("not_presented");
    await h.userSays("u2", "Yes.");
    await h.ev({ type: "response.created", response: { id: "r3" } });
    await h.done("r3", [h.fnCall("confirm_answers", confirm(1, "prop_1"), "call_c")]);
    expect(h.outputs().at(-1)).toMatchObject({ ok: false, code: "CONFIRMATION_NOT_PRESENTED" });
  });

  it("a spelled-out read-back counts (letters-only match)", async () => {
    const h = await harness();
    await h.ev({ type: "input_audio_buffer.committed", item_id: "u1" });
    await h.ev({ type: "response.created", response: { id: "r1" } });
    await h.done("r1", [h.fnCall("propose_answers", propose(0), "call_p")]);
    await h.ev({ type: "response.created", response: { id: "r2" } });
    await h.ev({ type: "output_audio_buffer.started", response_id: "r2" });
    await h.done("r2", [h.say("Is that M-A-R-I-A?")]);
    await h.ev({ type: "output_audio_buffer.stopped", response_id: "r2" });
    expect((await h.state()).answers[FIRST_NAME]!.proposed!.presentation).toBe("delivered");
  });

  it("a duplicate response.done replays without a second mutation", async () => {
    const h = await harness();
    await h.ev({ type: "input_audio_buffer.committed", item_id: "u1" });
    await h.ev({ type: "response.created", response: { id: "r1" } });
    await h.done("r1", [h.fnCall("propose_answers", propose(0), "call_p")]);
    await h.done("r1", [h.fnCall("propose_answers", propose(0), "call_p")]);
    expect((await h.state()).version).toBe(1);
    expect(h.outputs()[1]).toMatchObject({ ok: true, replayed: true });
  });

  it("records correlated, metadata-only timeline entries", async () => {
    const h = await harness();
    await proposeAndReadBack(h);
    const executed = h.c.timeline.find((e) => e.kind === "tool_executed")!;
    expect(executed).toMatchObject({ responseId: "r1", toolCallId: "call_p", toolName: "propose_answers", status: "executed", version: 1, turnId: "turn_1" });
    expect(h.c.timeline.find((e) => e.kind === "model_audio_started")).toMatchObject({ responseId: "r1" });
    expect(JSON.stringify(h.c.timeline)).not.toContain("Maria");
  });

  describe("confirmation evidence from the user's own transcript", () => {
    async function readBackDelivered(h: Awaited<ReturnType<typeof harness>>) {
      await proposeAndReadBack(h);
      await h.ev({ type: "output_audio_buffer.stopped", response_id: "r1" });
    }

    it("waits for a transcript that arrives after response.done", async () => {
      const h = await harness();
      await readBackDelivered(h);
      await h.ev({ type: "input_audio_buffer.committed", item_id: "u2" });
      await h.ev({ type: "response.created", response: { id: "r3" } });
      // response.done arrives first; do not await idle so the transcript can land during the wait
      void h.c.handle({ type: "response.done", response: { id: "r3", status: "completed", output: [h.fnCall("confirm_answers", confirm(1, "prop_1"), "call_c")] } } as { type: string });
      void h.c.handle({ type: "conversation.item.input_audio_transcription.completed", item_id: "u2", transcript: "Yeah, that's right." } as { type: string });
      await h.c.idle();
      expect((await h.state()).answers[FIRST_NAME]!.status).toBe("confirmed");
    });

    it("a transcript that never arrives yields uncertain evidence (no confirmation)", async () => {
      const h = await harness();
      await readBackDelivered(h);
      await h.ev({ type: "input_audio_buffer.committed", item_id: "u2" });
      await h.ev({ type: "response.created", response: { id: "r3" } });
      await h.done("r3", [h.fnCall("confirm_answers", confirm(1, "prop_1"), "call_c")]);
      expect(h.outputs().at(-1)).toMatchObject({ ok: false, code: "CONFIRMATION_EVIDENCE_UNCERTAIN", reason: "transcript_unavailable" });
      expect(h.c.timeline.some((e) => e.kind === "user_transcript_wait_timeout")).toBe(true);
    });

    it("a model that confirms after the user said no is rejected", async () => {
      const h = await harness();
      await readBackDelivered(h);
      await h.userSays("u2", "No, that's wrong.");
      await h.ev({ type: "response.created", response: { id: "r3" } });
      await h.done("r3", [h.fnCall("confirm_answers", confirm(1, "prop_1"), "call_c")]);
      expect(h.outputs().at(-1)).toMatchObject({ ok: false, code: "CONFIRMATION_NOT_AFFIRMATIVE" });
      expect((await h.state()).answers[FIRST_NAME]!.status).toBe("proposed");
    });

    it("an unexpected-script transcript is uncertain", async () => {
      const h = await harness();
      await readBackDelivered(h);
      await h.userSays("u2", "啊");
      await h.ev({ type: "response.created", response: { id: "r3" } });
      await h.done("r3", [h.fnCall("confirm_answers", confirm(1, "prop_1"), "call_c")]);
      expect(h.outputs().at(-1)).toMatchObject({ ok: false, code: "CONFIRMATION_EVIDENCE_UNCERTAIN" });
      expect(h.c.timeline.find((e) => e.kind === "user_transcript")?.code).toContain("unexpected_script");
    });

    it("combines a reply split into two VAD turns", async () => {
      const h = await harness();
      await readBackDelivered(h);
      await h.userSays("u2", "Yes,");
      await h.userSays("u3", "that's right.");
      await h.ev({ type: "response.created", response: { id: "r3" } });
      await h.done("r3", [h.fnCall("confirm_answers", confirm(1, "prop_1"), "call_c")]);
      expect((await h.state()).answers[FIRST_NAME]!.status).toBe("confirmed");
    });

    it("the timeline never contains transcript text", async () => {
      const h = await harness();
      await readBackDelivered(h);
      await h.userSays("u2", "Yes, that's correct.");
      expect(JSON.stringify(h.c.timeline)).not.toContain("correct");
    });
  });
});

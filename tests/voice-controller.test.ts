import { describe, expect, it } from "vitest";
import { createExecutor } from "@/core/harness/executor";
import { InMemoryApplicationStateRepository } from "@/core/state/in-memory-repository";
import type { TrustedScope } from "@/core/state/types";
import { VoiceSessionController } from "@/integrations/realtime/voice-session-controller";
import type { VoiceMode } from "@/core/voice/input-gate";
import { FIRST_NAME } from "./helpers";

const scope: TrustedScope = { sessionId: "vs_1", applicationId: "app_vs_1", actorId: "demo-actor", channel: "voice" };

/** Default: legacy mode (input gate off, VAD drives responses), as in TASK-002.1. */
async function harness(opts: { inputGate?: boolean; mode?: VoiceMode; bargeIn?: "immediate" | "after_accept" } = {}) {
  const repo = new InMemoryApplicationStateRepository();
  await repo.createSession(scope, [FIRST_NAME]);
  let n = 0;
  const execute = createExecutor({ repo, newProposalId: () => `prop_${++n}` });
  const sent: Record<string, unknown>[] = [];
  let t = 0;
  const advance = (ms: number) => (t += ms);
  const c = new VoiceSessionController({ scope, repo, execute, send: (e) => sent.push(e), clock: () => (t += 10), transcriptWaitMs: 60, inputGate: opts.inputGate ?? false, mode: opts.mode ?? "hands_free", ...(opts.bargeIn ? { bargeIn: opts.bargeIn } : {}) });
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
      .filter((e) => e.type === "conversation.item.create" && (e.item as { type?: string }).type === "function_call_output")
      .map((e) => JSON.parse((e.item as { output: string }).output) as Record<string, unknown>);
  const responseCreates = () => sent.filter((e) => e.type === "response.create").length;
  return { c, ev, userSays, fnCall, say, done, state, outputs, responseCreates, repo, sent, advance };
}

const propose = (v: number, value = "Maria") => ({ expectedVersion: v, answers: [{ fieldId: FIRST_NAME, value }] });
const confirm = (v: number, proposalId: string) => ({ expectedVersion: v, confirmations: [{ proposalId, fieldId: FIRST_NAME }] });

/** User says a name; model proposes; read-back plays out fully. */
async function proposeAndReadBack(h: Awaited<ReturnType<typeof harness>>) {
  await h.ev({ type: "input_audio_buffer.speech_started" });
  await h.ev({ type: "input_audio_buffer.speech_stopped" });
  await h.userSays("u1", "My first name is Maria.");
  await h.ev({ type: "response.created", response: { id: "r1" } });
  await h.ev({ type: "output_audio_buffer.started", response_id: "r1" });
  await h.done("r1", [h.say("Got it."), h.fnCall("propose_answers", propose(0), "call_p")]);
  await h.ev({ type: "response.created", response: { id: "r2" } }); // read-back response, appended to the same buffer
  await h.done("r2", [h.say("I have your first name as Maria. Is that right?")]);
}

describe("VoiceSessionController", () => {
  it("does not execute on argument deltas or arguments.done; only at response.done", async () => {
    const h = await harness();
    await h.userSays("u1", "My first name is Maria.");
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
    await h.userSays("u1", "My first name is Maria.");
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
    await h.userSays("u1", "My first name is Maria.");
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
    await h.userSays("u1", "My first name is Maria.");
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
    await h.userSays("u1", "My first name is Maria.");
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
      expect([...h.c.timeline].reverse().find((e) => e.kind === "user_transcript")?.code).toContain("unexpected_script");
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

describe("VoiceSessionController with the input gate (TASK-002.2)", () => {
  const lp = (...probs: number[]) => probs.map((p) => ({ logprob: Math.log(p) }));
  const gated = (opts: { bargeIn?: "immediate" | "after_accept"; mode?: VoiceMode } = {}) => harness({ inputGate: true, ...opts });
  type H = Awaited<ReturnType<typeof harness>>;
  /** One VAD segment with its transcript (and optional token probabilities). */
  // Events are enqueued without waiting for idle: a gate decision waits for
  // the transcript, which (as live) arrives as a later event.
  const push = (h: H, e: Record<string, unknown>) => void h.c.handle(e as { type: string });
  async function segment(h: H, itemId: string, transcript: string, probs?: number[]) {
    push(h, { type: "input_audio_buffer.speech_started", item_id: itemId });
    push(h, { type: "input_audio_buffer.speech_stopped", item_id: itemId });
    push(h, { type: "input_audio_buffer.committed", item_id: itemId });
    await h.ev({ type: "conversation.item.input_audio_transcription.completed", item_id: itemId, transcript, ...(probs ? { logprobs: lp(...probs) } : {}) });
  }
  const deletes = (h: H) => h.sent.filter((e) => e.type === "conversation.item.delete").map((e) => e.item_id);
  const kinds = (h: H) => h.c.timeline.map((e) => e.kind);
  const HIGH = [0.95, 0.97, 0.99];

  it("noise-only input gets no response and is removed from the model's context", async () => {
    const h = await gated();
    await segment(h, "n1", "");
    await segment(h, "n2", "Um.");
    await segment(h, "n3", "Yen Cody people reba?", [0.3, 0.4, 0.2, 0.5, 0.6]);
    expect(h.responseCreates()).toBe(0);
    expect(deletes(h)).toEqual(["n1", "n2", "n3"]);
    expect(h.c.rejectedInARow).toBe(3);
    expect(h.c.inputTurns().map((t) => t.state)).toEqual(["rejected", "rejected", "rejected"]);
    expect(JSON.stringify(h.c.timeline)).not.toContain("Cody");
  });

  it("an accepted turn gets exactly one response", async () => {
    const h = await gated();
    await segment(h, "u1", "Let's start.", HIGH);
    expect(h.responseCreates()).toBe(1);
    expect(deletes(h)).toEqual([]);
    expect(h.c.timeline.find((e) => e.kind === "turn_accepted")).toMatchObject({ turnId: "turn_1", reason: "clear_speech" });
    expect(h.c.rejectedInARow).toBe(0);
  });

  it("valid speech immediately after rejected noise is answered once", async () => {
    const h = await gated();
    await segment(h, "n1", "Mumma.", [0.4, 0.3]);
    await segment(h, "u2", "My first name is Maria.", HIGH);
    expect(h.responseCreates()).toBe(1);
    expect(deletes(h)).toEqual(["n1"]);
  });

  it("waits for the newest segment: a split answer gets one response, not two", async () => {
    const h = await gated();
    push(h, { type: "input_audio_buffer.speech_started", item_id: "u1" });
    push(h, { type: "input_audio_buffer.committed", item_id: "u1" });
    push(h, { type: "input_audio_buffer.speech_started", item_id: "u2" }); // still talking
    await h.ev({ type: "conversation.item.input_audio_transcription.completed", item_id: "u1", transcript: "My first name is", logprobs: lp(...HIGH) });
    expect(h.responseCreates()).toBe(0); // u2 undecided
    push(h, { type: "input_audio_buffer.committed", item_id: "u2" });
    await h.ev({ type: "conversation.item.input_audio_transcription.completed", item_id: "u2", transcript: "Maria.", logprobs: lp(0.9, 0.95) });
    expect(h.responseCreates()).toBe(1);
  });

  it("a transcript arriving after the wait cannot accept the obsolete turn", async () => {
    const h = await gated();
    await h.ev({ type: "input_audio_buffer.speech_started", item_id: "u1" });
    await h.ev({ type: "input_audio_buffer.committed", item_id: "u1" });
    await new Promise((r) => setTimeout(r, 120)); // transcriptWaitMs = 60
    await h.c.idle();
    await h.ev({ type: "conversation.item.input_audio_transcription.completed", item_id: "u1", transcript: "Yes, that's right.", logprobs: lp(...HIGH) });
    expect(h.c.inputTurns()[0]).toMatchObject({ state: "rejected", reason: "transcript_unavailable" });
    expect(h.responseCreates()).toBe(0);
  });

  it("does not create a response while another is generating; creates it at response.done", async () => {
    const h = await gated();
    await h.ev({ type: "response.created", response: { id: "r0" } }); // e.g. greeting
    await segment(h, "u1", "Let's start.", HIGH); // bargeIn cancels r0
    expect(h.sent.find((e) => e.type === "response.cancel")).toMatchObject({ response_id: "r0" });
    expect(h.responseCreates()).toBe(0);
    await h.done("r0", [], "cancelled");
    expect(h.responseCreates()).toBe(1);
  });

  it("an unsupported name is never proposed ('Let's start' -> 'Scott')", async () => {
    const h = await gated();
    await segment(h, "u1", "Let's start.", HIGH);
    await h.ev({ type: "response.created", response: { id: "r1" } });
    await h.done("r1", [h.fnCall("propose_answers", propose(0, "Scott"), "call_p")]);
    expect(h.outputs().at(-1)).toMatchObject({ ok: false, code: "PROPOSAL_NOT_SUPPORTED" });
    expect((await h.state()).answers[FIRST_NAME]!.status).toBe("unanswered");
    expect((await h.state()).version).toBe(0);
  });

  it("a name from rejected background speech never grounds a proposal", async () => {
    const h = await gated();
    await segment(h, "n1", "My name is Molly.", [0.3, 0.3, 0.3, 0.4]); // low-confidence background
    await segment(h, "u2", "Let's start.", HIGH);
    await h.ev({ type: "response.created", response: { id: "r1" } });
    await h.done("r1", [h.fnCall("propose_answers", propose(0, "Molly"), "call_p")]);
    expect(h.outputs().at(-1)).toMatchObject({ ok: false, code: "PROPOSAL_NOT_SUPPORTED" });
  });

  it("the user's own name is proposed (grounded in the accepted turn)", async () => {
    const h = await gated();
    await segment(h, "u1", "My first name is Maria.", HIGH);
    await h.ev({ type: "response.created", response: { id: "r1" } });
    await h.done("r1", [h.fnCall("propose_answers", propose(0, "Maria"), "call_p")]);
    expect(h.outputs().at(-1)).toMatchObject({ ok: true });
    expect([...h.c.timeline].reverse().find((e) => e.kind === "tool_executed")?.reason).toBe("utterances:affirmative:value_in_user_words");
    expect(h.responseCreates()).toBe(2); // the turn, then the continuation for the tool result
  });

  async function readBack(h: H) {
    await segment(h, "u1", "My first name is Maria.", HIGH);
    await h.ev({ type: "response.created", response: { id: "r1" } });
    await h.ev({ type: "output_audio_buffer.started", response_id: "r1" });
    await h.done("r1", [h.fnCall("propose_answers", propose(0, "Maria"), "call_p")]);
    await h.ev({ type: "response.created", response: { id: "r2" } });
    await h.done("r2", [h.say("I have Maria. Is that right?")]);
    await h.ev({ type: "output_audio_buffer.stopped", response_id: "r1" });
    expect((await h.state()).answers[FIRST_NAME]!.proposed!.presentation).toBe("delivered");
  }

  it("a rejected background 'yeah, that's right' is never confirmation evidence", async () => {
    const h = await gated();
    await readBack(h);
    await segment(h, "n2", "Yeah, that's right.", [0.4, 0.3, 0.5, 0.4]);
    expect(h.c.inputTurns().at(-1)).toMatchObject({ state: "rejected" });
    // Even if the model tried to confirm, there is no accepted reply.
    await h.ev({ type: "response.created", response: { id: "r3" } });
    await h.done("r3", [h.fnCall("confirm_answers", confirm(1, "prop_1"), "call_c")]);
    expect(h.outputs().at(-1)).toMatchObject({ ok: false, code: "CONFIRMATION_EVIDENCE_UNCERTAIN", reason: "no_user_reply" });
    expect((await h.state()).answers[FIRST_NAME]!.status).toBe("proposed");
  });

  it("an intentional 'yes' after rejected noise confirms", async () => {
    const h = await gated();
    await readBack(h);
    await segment(h, "n2", "", undefined);
    await segment(h, "u3", "Yes.", [0.98, 0.99]);
    await h.ev({ type: "response.created", response: { id: "r3" } });
    await h.done("r3", [h.fnCall("confirm_answers", confirm(1, "prop_1"), "call_c")]);
    expect((await h.state()).answers[FIRST_NAME]!.status).toBe("confirmed");
  });

  it("noise during a finished response does not fence its tool call (rejected speech is not newer user input)", async () => {
    const h = await gated();
    await segment(h, "u1", "My first name is Maria.", HIGH);
    await h.ev({ type: "response.created", response: { id: "r1" } });
    await h.ev({ type: "input_audio_buffer.speech_started", item_id: "n2" }); // cancels r1 under immediate barge-in...
    // ...but the provider had already finished r1 with a completed call:
    void h.c.handle({ type: "response.done", response: { id: "r1", status: "completed", output: [h.fnCall("propose_answers", propose(0), "call_p")] } } as { type: string });
    void h.c.handle({ type: "input_audio_buffer.committed", item_id: "n2" } as { type: string });
    void h.c.handle({ type: "conversation.item.input_audio_transcription.completed", item_id: "n2", transcript: "" } as { type: string });
    await h.c.idle();
    expect(h.outputs().at(-1)).toMatchObject({ ok: true, tool: "propose_answers" });
  });

  it("accepted newer speech does fence the older call (STALE_TURN)", async () => {
    const h = await gated();
    await segment(h, "u1", "My first name is Maria.", HIGH);
    await h.ev({ type: "response.created", response: { id: "r1" } });
    await h.ev({ type: "input_audio_buffer.speech_started", item_id: "u2" });
    void h.c.handle({ type: "response.done", response: { id: "r1", status: "completed", output: [h.fnCall("propose_answers", propose(0), "call_p")] } } as { type: string });
    void h.c.handle({ type: "input_audio_buffer.committed", item_id: "u2" } as { type: string });
    void h.c.handle({ type: "conversation.item.input_audio_transcription.completed", item_id: "u2", transcript: "Sorry, it's Marie.", logprobs: lp(...HIGH) } as { type: string });
    await h.c.idle();
    expect(h.outputs().at(-1)).toMatchObject({ ok: false, code: "STALE_TURN" });
  });

  it("distance heuristic: once the user has been heard, much quieter clear speech is ignored", async () => {
    const h = await gated();
    h.c.onInputLevel("u1", -22);
    await segment(h, "u1", "My first name is Maria.", HIGH);
    h.c.onInputLevel("b2", -41); // TV across the room
    await segment(h, "b2", "Yeah, that's right.", HIGH);
    h.c.onInputLevel("u3", -25);
    await segment(h, "u3", "Yes.", [0.98, 0.99]);
    expect(h.c.inputTurns().map((t) => `${t.state}:${t.reason}`)).toEqual(["accepted:clear_speech", "rejected:distant_voice", "accepted:clear_speech"]);
    expect(h.c.inputTurns()[1]).toMatchObject({ levelDb: -41 });
  });

  it("a missing level report does not block the turn (bounded wait)", async () => {
    const h = await gated();
    await segment(h, "u1", "Let's start.", HIGH);
    expect(h.c.inputTurns()[0]).toMatchObject({ state: "accepted", levelDb: null });
  });

  describe("controlled barge-in", () => {
    it("immediate: speech start cancels generation and clears unplayed audio", async () => {
      const h = await gated();
      await h.ev({ type: "response.created", response: { id: "r1" } });
      await h.ev({ type: "output_audio_buffer.started", response_id: "r1" });
      await h.ev({ type: "input_audio_buffer.speech_started", item_id: "u1" });
      expect(h.sent.filter((e) => e.type === "response.cancel" || e.type === "output_audio_buffer.clear").map((e) => e.type)).toEqual([
        "response.cancel",
        "output_audio_buffer.clear",
      ]);
      expect(kinds(h)).toContain("barge_in");
    });

    it("noise that cut the assistant off is rejected and the assistant resumes once", async () => {
      const h = await gated();
      await h.ev({ type: "response.created", response: { id: "r1" } });
      await h.ev({ type: "output_audio_buffer.started", response_id: "r1" });
      await segment(h, "n1", "Mumma.", [0.3, 0.2]);
      expect(h.responseCreates()).toBe(0); // r1 still generating (cancel in flight)
      await h.done("r1", [h.say("What is your first")], "cancelled");
      await h.ev({ type: "output_audio_buffer.cleared", response_id: "r1" });
      expect(h.responseCreates()).toBe(1);
      const note = h.sent.find((e) => e.type === "conversation.item.create" && (e.item as { role?: string }).role === "system");
      expect(JSON.stringify(note)).toContain("Background sound");
      expect([...h.c.timeline].reverse().find((e) => e.kind === "response_requested")?.reason).toBe("resume");
    });

    it("after_accept: the assistant keeps talking through noise", async () => {
      const h = await gated({ bargeIn: "after_accept" });
      await h.ev({ type: "response.created", response: { id: "r1" } });
      await h.ev({ type: "output_audio_buffer.started", response_id: "r1" });
      await segment(h, "n1", "", undefined);
      expect(h.sent.some((e) => e.type === "response.cancel" || e.type === "output_audio_buffer.clear")).toBe(false);
      expect(h.responseCreates()).toBe(0);
    });

    it("after_accept: an accepted turn cuts the assistant off, then gets one response", async () => {
      const h = await gated({ bargeIn: "after_accept" });
      await h.ev({ type: "response.created", response: { id: "r1" } });
      await h.ev({ type: "output_audio_buffer.started", response_id: "r1" });
      await segment(h, "u1", "Wait, stop.", HIGH);
      expect(h.sent.some((e) => e.type === "response.cancel")).toBe(true);
      await h.done("r1", [], "cancelled");
      expect(h.responseCreates()).toBe(1);
    });
  });

  describe("push-to-talk", () => {
    it("press clears the input buffer (and cuts the assistant off); release commits; the gate then answers once", async () => {
      const h = await gated({ mode: "push_to_talk" });
      await h.ev({ type: "response.created", response: { id: "r1" } });
      await h.ev({ type: "output_audio_buffer.started", response_id: "r1" });
      await h.c.pttStart();
      expect(h.sent.map((e) => e.type)).toEqual(["response.cancel", "output_audio_buffer.clear", "input_audio_buffer.clear"]);
      h.advance(1200);
      await h.c.pttStop();
      expect(h.sent.at(-1)).toMatchObject({ type: "input_audio_buffer.commit" });
      await h.done("r1", [], "cancelled");
      push(h, { type: "input_audio_buffer.committed", item_id: "p1" });
      await h.ev({ type: "conversation.item.input_audio_transcription.completed", item_id: "p1", transcript: "Siobhan.", logprobs: lp(0.3, 0.1) });
      expect(h.c.inputTurns().at(-1)).toMatchObject({ state: "accepted", reason: "push_to_talk" });
      expect(h.responseCreates()).toBe(1);
    });

    it("a quick tap is cleared, never committed, and gets no response", async () => {
      const h = await gated({ mode: "push_to_talk" });
      await h.c.pttStart();
      await h.c.pttStop(); // ~10 ms later on the test clock
      expect(h.sent.map((e) => e.type)).toEqual(["input_audio_buffer.clear", "input_audio_buffer.clear"]);
      expect(h.c.inputTurns().at(-1)).toMatchObject({ state: "rejected", reason: "too_short" });
      expect(h.responseCreates()).toBe(0);
    });

    it("a release with no audio is rejected as too short and gets no response", async () => {
      const h = await gated({ mode: "push_to_talk" });
      await h.c.pttStart();
      h.advance(600);
      await h.c.pttStop();
      await h.ev({ type: "error", error: { type: "invalid_request_error", code: "input_audio_buffer_commit_empty" } });
      expect(h.c.inputTurns().at(-1)).toMatchObject({ state: "rejected", reason: "too_short" });
      expect(h.responseCreates()).toBe(0);
    });

    it("push-to-talk controls are ignored in hands-free mode", async () => {
      const h = await gated();
      await h.c.pttStart();
      await h.c.pttStop();
      expect(h.sent).toEqual([]);
    });
  });
});

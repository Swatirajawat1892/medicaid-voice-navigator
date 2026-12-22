import { describe, expect, it } from "vitest";
import { createExecutor } from "@/core/harness/executor";
import { InMemoryApplicationStateRepository } from "@/core/state/in-memory-repository";
import type { TrustedScope } from "@/core/state/types";
import { CLARIFY_NOTE, RESUME_NOTE, VoiceSessionController } from "@/integrations/realtime/voice-session-controller";
import { FIRST_NAME } from "./helpers";

/**
 * Guarded input mode (TASK-002.2). Deterministic sideband event sequences;
 * the server never auto-creates responses (create_response:false), so every
 * response.created below follows a response.create the controller sent.
 */
const scope: TrustedScope = { sessionId: "vs_g", applicationId: "app_vs_g", actorId: "demo-actor", channel: "voice" };
const WAIT = 60;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const lp = (min: number) => [{ logprob: Math.log(0.95) }, { logprob: Math.log(min) }];

async function harness(opts: { inputMode?: "audio" | "text" } = {}) {
  const repo = new InMemoryApplicationStateRepository();
  await repo.createSession(scope, [FIRST_NAME]);
  let n = 0;
  const execute = createExecutor({ repo, newProposalId: () => `prop_${++n}` });
  const sent: Record<string, unknown>[] = [];
  let t = 0;
  const c = new VoiceSessionController({
    scope, repo, execute, send: (e) => sent.push(e), clock: () => (t += 10), transcriptWaitMs: WAIT, gate: "guarded", inputMode: opts.inputMode ?? "audio",
  });
  const ev = async (e: Record<string, unknown>) => {
    await c.handle(e as { type: string });
    await c.idle();
  };
  let audioMs = 0;
  /** VAD segment + commit (no transcript yet). */
  const commit = async (itemId: string, speechMs = 1200) => {
    await ev({ type: "input_audio_buffer.speech_started", audio_start_ms: audioMs });
    audioMs += speechMs;
    await ev({ type: "input_audio_buffer.speech_stopped", audio_end_ms: audioMs });
    await ev({ type: "input_audio_buffer.committed", item_id: itemId });
  };
  const transcript = (itemId: string, text: string, min = 0.95) =>
    ev({ type: "conversation.item.input_audio_transcription.completed", item_id: itemId, transcript: text, logprobs: lp(min) });
  const userSays = async (itemId: string, text: string, opts2: { min?: number; speechMs?: number } = {}) => {
    await commit(itemId, opts2.speechMs);
    await transcript(itemId, text, opts2.min);
  };
  const fnCall = (name: string, args: unknown, callId: string) => ({ type: "function_call", name, arguments: JSON.stringify(args), call_id: callId, status: "completed" });
  const say = (text: string) => ({ type: "message", role: "assistant", content: [{ type: "output_audio", transcript: text }] });
  /** Server answers our response.create. */
  const respond = async (id: string, output: unknown[] = [say("Okay.")], status = "completed") => {
    await ev({ type: "response.created", response: { id } });
    await ev({ type: "output_audio_buffer.started", response_id: id });
    await ev({ type: "response.done", response: { id, status, output } });
  };
  const creates = () => sent.filter((e) => e.type === "response.create");
  const deletes = () => sent.filter((e) => e.type === "conversation.item.delete").map((e) => e.item_id);
  const outputs = () =>
    sent
      .filter((e) => e.type === "conversation.item.create" && (e.item as { type?: string }).type === "function_call_output")
      .map((e) => JSON.parse((e.item as { output: string }).output) as Record<string, unknown>);
  const state = async () => (await repo.getState(scope.sessionId))!;
  const turn = (itemId: string) => c.inputTurns().find((x) => x.itemId === itemId)!;
  return { c, ev, commit, transcript, userSays, fnCall, say, respond, creates, deletes, outputs, state, turn, sent };
}

const propose = (v: number, value: string) => ({ expectedVersion: v, answers: [{ fieldId: FIRST_NAME, value }] });
const confirm = (v: number, proposalId: string) => ({ expectedVersion: v, confirmations: [{ proposalId, fieldId: FIRST_NAME }] });

/** Name accepted, proposed and read back fully. Leaves state at version 1 with a delivered read-back. */
async function nameReadBack(h: Awaited<ReturnType<typeof harness>>) {
  await h.userSays("u1", "My first name is Maria.");
  await h.respond("r1", [h.say("Thanks."), h.fnCall("propose_answers", propose(0, "Maria"), "call_p")]);
  await h.respond("r2", [h.say("I have Maria, M-A-R-I-A. Is that right?")]); // continuation
  await h.ev({ type: "output_audio_buffer.stopped", response_id: "r1" });
  expect((await h.state()).answers[FIRST_NAME]!.proposed!.presentation).toBe("delivered");
}

describe("guarded input gate (VoiceSessionController)", () => {
  it("silence: only the greeting, exactly once, and no response afterwards", async () => {
    const h = await harness();
    h.c.requestGreeting();
    h.c.requestGreeting(); // e.g. a sideband reconnect must not greet again
    await h.c.idle();
    await h.respond("r0", [h.say("Hi, I'm an AI assistant. What is the applicant's first name?")]);
    await h.ev({ type: "output_audio_buffer.stopped", response_id: "r0" });
    await sleep(WAIT * 2);
    await h.c.idle();
    expect(h.creates()).toHaveLength(1);
    expect(h.c.timeline.filter((e) => e.kind === "greeting_requested")).toHaveLength(1);
  });

  it("noise-only input: rejected, removed from context, no response, no mutation", async () => {
    const h = await harness();
    await h.userSays("n1", "");
    await h.userSays("n2", "Ba ba ba, da da da, goo goo ga.");
    expect(h.turn("n1")).toMatchObject({ decision: "rejected", reason: "empty" });
    expect(h.turn("n2")).toMatchObject({ decision: "rejected", reason: "noise_only" });
    expect(h.deletes()).toEqual(["n1", "n2"]);
    expect(h.creates()).toHaveLength(0);
    expect((await h.state()).version).toBe(0);
  });

  it("rejected item deletion is acknowledged by conversation.item.deleted", async () => {
    const h = await harness();
    await h.userSays("n1", "");
    expect(h.turn("n1").itemState).toBe("delete_requested");
    await h.ev({ type: "conversation.item.deleted", item_id: "n1" });
    expect(h.turn("n1").itemState).toBe("deleted");
  });

  it("a delete the provider refuses is recorded as failed", async () => {
    const h = await harness();
    await h.userSays("n1", "");
    await h.ev({ type: "error", error: { type: "invalid_request_error", code: "item_not_found", event_id: "gate_del_n1" } });
    expect(h.turn("n1").itemState).toBe("delete_failed");
  });

  it("low-confidence fabricated affirmation: clarify once, no tools, never confirms", async () => {
    const h = await harness();
    await nameReadBack(h);
    const before = h.creates().length;
    await h.userSays("u2", "Yes, that's right.", { min: 0.05, speechMs: 900 });
    expect(h.turn("u2")).toMatchObject({ decision: "clarify", reason: "low_confidence", itemState: "delete_requested" });
    const clarify = h.creates().at(-1)!;
    expect(h.creates()).toHaveLength(before + 1);
    expect(clarify.response).toMatchObject({ tool_choice: "none" });
    expect(String((clarify.response as { instructions: string }).instructions)).toContain(CLARIFY_NOTE);
    // Even if a model confirms in that response, the clarify turn is not evidence.
    await h.respond("r3", [h.fnCall("confirm_answers", confirm(1, "prop_1"), "call_c")]);
    expect(h.outputs().at(-1)).toMatchObject({ ok: false, code: "CONFIRMATION_EVIDENCE_UNCERTAIN" });
    expect((await h.state()).answers[FIRST_NAME]!.status).toBe("proposed");
  });

  it("asks again for short unclear speech, at most three times in a row (TASK-REL-002); longer unclear speech in a row is the room", async () => {
    const h = await harness();
    for (const [i, id] of ["u1", "u2", "u3"].entries()) {
      await h.userSays(id, "No, that's right.", { min: 0.05 });
      expect(h.turn(id)).toMatchObject({ decision: "clarify" });
      expect(h.creates()).toHaveLength(i + 1);
      await h.respond(`r${i + 1}`, [h.say("Sorry, I didn't catch that.")]);
    }
    await h.userSays("u4", "No, that's right.", { min: 0.05 });
    expect(h.turn("u4")).toMatchObject({ decision: "rejected", reason: "clarify_limit:low_confidence" });
    expect(h.creates()).toHaveLength(3);
    const k = await harness();
    await k.userSays("k1", "No, that's right.", { min: 0.05 });
    await k.respond("q1", [k.say("Sorry, I didn't catch that.")]);
    await k.userSays("k2", "Did you remember to call your sister about the dinner on Sunday evening?", { min: 0.05 });
    expect(k.turn("k2")).toMatchObject({ decision: "rejected", reason: "clarify_limit:low_confidence" });
  });

  it.each([
    ["Great. Now let's start.", "Scott"],
    ["I'm ready.", "Brittany"],
    ["Okay.", "Molly"],
    ["My friend's name is Emily.", "Emily"],
  ])("accepted %j cannot propose %s (unsupported name, no mutation)", async (said, invented) => {
    const h = await harness();
    await h.userSays("u1", said);
    expect(h.turn("u1").decision).toBe("accepted");
    await h.respond("r1", [h.fnCall("propose_answers", propose(0, invented), "call_p")]);
    expect(h.outputs().at(-1)).toMatchObject({ ok: false, code: "PROPOSAL_NOT_SUPPORTED" });
    const s = await h.state();
    expect(s.version).toBe(0);
    expect(s.answers[FIRST_NAME]!.proposed).toBeNull();
  });

  it("valid first name is proposed from the accepted turn (one response per turn)", async () => {
    const h = await harness();
    await h.userSays("u1", "My first name is Maria.");
    expect(h.creates()).toHaveLength(1);
    await h.respond("r1", [h.fnCall("propose_answers", propose(0, "Maria"), "call_p")]);
    expect(h.outputs().at(-1)).toMatchObject({ ok: true });
    expect((await h.state()).answers[FIRST_NAME]!.proposed!.value).toBe("Maria");
    expect(h.creates()).toHaveLength(2); // the turn + one continuation (read-back)
  });

  it("valid speech following rejected noise gets exactly one response", async () => {
    const h = await harness();
    await h.userSays("n1", "");
    await h.userSays("u1", "Maria.");
    expect(h.creates()).toHaveLength(1);
    expect(h.creates()[0]!.response).toBeUndefined(); // plain response, session tools available
  });

  it("late transcription after the timeout is ignored; the turn stays rejected", async () => {
    const h = await harness();
    await h.commit("u1");
    await sleep(WAIT * 2);
    await h.c.idle();
    expect(h.turn("u1")).toMatchObject({ decision: "rejected", reason: "transcript_timeout" });
    await h.transcript("u1", "My first name is Maria.");
    expect(h.c.timeline.some((e) => e.kind === "late_transcript_ignored")).toBe(true);
    expect(h.turn("u1").decision).toBe("rejected");
    expect(h.creates()).toHaveLength(0);
  });

  it("duplicate committed events create one candidate turn", async () => {
    const h = await harness();
    await h.commit("u1");
    await h.ev({ type: "input_audio_buffer.committed", item_id: "u1" });
    await h.transcript("u1", "Maria.");
    await h.transcript("u1", "Maria."); // duplicate transcript
    expect(h.c.inputTurns()).toHaveLength(1);
    expect(h.c.tracker.currentUserTurnSeq).toBe(1);
    expect(h.creates()).toHaveLength(1);
    expect(h.c.timeline.some((e) => e.kind === "duplicate_commit_ignored")).toBe(true);
    expect(h.c.timeline.some((e) => e.kind === "duplicate_transcript_ignored")).toBe(true);
  });

  it("a transcript that arrives before its commit is applied at the commit", async () => {
    const h = await harness();
    await h.transcript("u1", "Maria.");
    await h.commit("u1");
    expect(h.turn("u1").decision).toBe("accepted");
    expect(h.creates()).toHaveLength(1);
  });

  it("out-of-order decisions: waits for the earlier turn, then responds once to the newest accepted turn", async () => {
    const h = await harness();
    await h.commit("u1");
    await h.commit("u2");
    await h.transcript("u2", "My first name is Maria.");
    expect(h.creates()).toHaveLength(0); // u1 still pending
    await h.transcript("u1", "");
    expect(h.turn("u1").decision).toBe("rejected");
    expect(h.creates()).toHaveLength(1);
  });

  it("a newer accepted turn while a response is pending: no stale response.create, one response for the newest", async () => {
    const h = await harness();
    await h.userSays("u1", "Hello.");
    expect(h.creates()).toHaveLength(1);
    await h.userSays("u2", "My first name is Maria."); // before r1 was even created
    expect(h.creates()).toHaveLength(1);
    await h.respond("r1", [h.say("Hi.")], "cancelled");
    expect(h.creates()).toHaveLength(2);
  });

  it("no tool mutation from rejected turns (only accepted turns are evidence)", async () => {
    const h = await harness();
    await h.userSays("u1", "Hello.");
    await h.respond("r1", [h.say("Hi! What is the applicant's first name?")]);
    await h.userSays("n1", "My name is Stefanie.", { min: 0.005 }); // phantom from noise
    expect(h.turn("n1")).toMatchObject({ decision: "rejected" });
    // A (misbehaving) model proposes the phantom name anyway.
    await h.ev({ type: "response.created", response: { id: "rx" } });
    await h.ev({ type: "response.done", response: { id: "rx", status: "completed", output: [h.fnCall("propose_answers", propose(0, "Stefanie"), "call_x")] } });
    expect(h.outputs().at(-1)).toMatchObject({ ok: false, code: "PROPOSAL_NOT_SUPPORTED" });
    expect((await h.state()).version).toBe(0);
  });

  it("negative and ambiguous replies never confirm", async () => {
    for (const reply of ["No, that's wrong.", "Yes, my brother is coming tomorrow.", "Sure."]) {
      const h = await harness();
      await nameReadBack(h);
      await h.userSays("u2", reply);
      await h.respond("r3", [h.fnCall("confirm_answers", confirm(1, "prop_1"), "call_c")]);
      expect(h.outputs().at(-1)).toMatchObject({ ok: false });
      expect((await h.state()).answers[FIRST_NAME]!.status).toBe("proposed");
    }
  });

  it("explicit yes after the read-back confirms", async () => {
    const h = await harness();
    await nameReadBack(h);
    await h.userSays("u2", "Yes, that's correct.");
    await h.respond("r3", [h.fnCall("confirm_answers", confirm(1, "prop_1"), "call_c")]);
    expect((await h.state()).answers[FIRST_NAME]).toMatchObject({ status: "confirmed", confirmed: { value: "Maria" } });
  });

  it("intentional barge-in: assistant cut off, the user's accepted words get the next response", async () => {
    const h = await harness();
    await h.userSays("u1", "My first name is Maria.");
    await h.ev({ type: "response.created", response: { id: "r1" } });
    await h.ev({ type: "output_audio_buffer.started", response_id: "r1" });
    await h.ev({ type: "input_audio_buffer.speech_started", audio_start_ms: 50_000 });
    await h.ev({ type: "response.done", response: { id: "r1", status: "cancelled", status_details: { reason: "turn_detected" }, output: [h.fnCall("propose_answers", propose(0, "Maria"), "call_p")] } });
    await h.ev({ type: "output_audio_buffer.cleared", response_id: "r1" });
    await h.ev({ type: "input_audio_buffer.speech_stopped", audio_end_ms: 51_000 });
    await h.ev({ type: "input_audio_buffer.committed", item_id: "u2" });
    await h.transcript("u2", "Wait, sorry, hold on.");
    expect(h.outputs().at(-1)).toMatchObject({ ok: false, code: "RESPONSE_CANCELLED" });
    expect(h.turn("u2")).toMatchObject({ decision: "accepted", interruptedAssistant: true });
    const last = h.creates().at(-1)!;
    expect(last.response).toBeUndefined(); // a normal response to the user's words, not a resume
    expect(h.creates()).toHaveLength(2);
  });

  it("repeated noise interruptions: the assistant repeats its question once, then waits", async () => {
    const h = await harness();
    const interruptWithNoise = async (respId: string, itemId: string) => {
      await h.ev({ type: "input_audio_buffer.speech_started", audio_start_ms: 0 });
      await h.ev({ type: "response.done", response: { id: respId, status: "cancelled", status_details: { reason: "turn_detected" }, output: [h.say("What is the")] } });
      await h.ev({ type: "output_audio_buffer.cleared", response_id: respId });
      await h.ev({ type: "input_audio_buffer.speech_stopped", audio_end_ms: 900 });
      await h.ev({ type: "input_audio_buffer.committed", item_id: itemId });
      await h.transcript(itemId, "");
    };
    h.c.requestGreeting();
    await h.ev({ type: "response.created", response: { id: "r0" } });
    await h.ev({ type: "output_audio_buffer.started", response_id: "r0" });
    await interruptWithNoise("r0", "n1");
    const resume = h.creates().at(-1)!;
    expect(String((resume.response as { instructions: string }).instructions)).toContain(RESUME_NOTE);
    expect(resume.response).toMatchObject({ tool_choice: "none" });
    await h.ev({ type: "response.created", response: { id: "r1" } });
    await h.ev({ type: "output_audio_buffer.started", response_id: "r1" });
    await interruptWithNoise("r1", "n2");
    expect(h.creates()).toHaveLength(2); // greeting + one resume, not a loop
  });

  it("a tool continuation superseded by a newer accepted turn is not requested", async () => {
    const h = await harness();
    await h.userSays("u1", "My first name is Maria.");
    await h.ev({ type: "response.created", response: { id: "r1" } });
    await h.commit("u2"); // user keeps talking before the tool result
    // Do not await idle between: the tool call waits for u2's gate decision.
    void h.c.handle({ type: "response.done", response: { id: "r1", status: "completed", output: [h.fnCall("propose_answers", propose(0, "Maria"), "call_p")] } });
    void h.c.handle({ type: "conversation.item.input_audio_transcription.completed", item_id: "u2", transcript: "Actually, spell it M-A-R-I-A.", logprobs: lp(0.95) });
    await h.c.idle();
    expect(h.outputs().at(-1)).toMatchObject({ ok: false, code: "STALE_TURN" });
    expect(h.creates()).toHaveLength(2); // u1, then u2 (no continuation for r1)
    expect(h.c.timeline.filter((e) => e.kind === "response_requested").map((e) => e.reason)).toEqual(["turn:forced_propose", "turn:forced_propose"]);
  });

  it("noise during a tool call does not fence a legitimate proposal", async () => {
    const h = await harness();
    await h.userSays("u1", "My first name is Maria.");
    await h.ev({ type: "response.created", response: { id: "r1" } });
    await h.commit("n1"); // a cough
    void h.c.handle({ type: "response.done", response: { id: "r1", status: "completed", output: [h.fnCall("propose_answers", propose(0, "Maria"), "call_p")] } });
    void h.c.handle({ type: "conversation.item.input_audio_transcription.completed", item_id: "n1", transcript: "", logprobs: null });
    await h.c.idle();
    expect(h.outputs().at(-1)).toMatchObject({ ok: true });
    expect(h.c.timeline.filter((e) => e.kind === "response_requested").map((e) => e.reason)).toEqual(["turn:forced_propose", "continuation"]);
  });

  describe("text input mode (acknowledged sequencing)", () => {
    const textItem = (h: Awaited<ReturnType<typeof harness>>) =>
      (h.sent.find((e) => e.type === "conversation.item.create" && (e.item as { type?: string }).type === "message")?.item as { id: string } | undefined)?.id;

    it("delete -> ack -> create -> ack -> exactly one response; never both representations", async () => {
      const h = await harness({ inputMode: "text" });
      await h.userSays("u1", "My first name is Maria.");
      expect(h.sent.map((e) => e.type)).toEqual(["conversation.item.delete"]); // waits for the ack
      expect(h.turn("u1").textReplace).toBe("deleting");
      await h.ev({ type: "conversation.item.deleted", item_id: "u1" });
      expect(h.sent.at(-1)).toMatchObject({ type: "conversation.item.create", item: { type: "message", role: "user", content: [{ type: "input_text", text: "My first name is Maria." }] } });
      expect(h.creates()).toHaveLength(0); // not before the create ack
      await h.ev({ type: "conversation.item.added", item: { id: textItem(h), type: "message", role: "user" } });
      expect(h.turn("u1")).toMatchObject({ textReplace: "ready", itemState: "replaced_by_text" });
      expect(h.creates()).toHaveLength(1);
      await h.ev({ type: "conversation.item.done", item: { id: textItem(h) } });
      expect(h.creates()).toHaveLength(1);
    });

    it("a refused delete never falls back to the audio: the user is asked to repeat", async () => {
      const h = await harness({ inputMode: "text" });
      await h.userSays("u1", "My first name is Maria.");
      await h.ev({ type: "error", error: { type: "invalid_request_error", code: "item_delete_invalid_item_id", event_id: "gate_del_u1" } });
      expect(h.turn("u1")).toMatchObject({ textReplace: "failed", decision: "clarify", reason: "text_replace_failed:delete_failed" });
      expect(h.sent.some((e) => e.type === "conversation.item.create")).toBe(false);
      expect(h.creates()).toHaveLength(1);
      expect(h.creates()[0]!.response).toMatchObject({ tool_choice: "none" });
    });

    it("a create that is never acknowledged times out into a clarify; a late item is removed", async () => {
      const h = await harness({ inputMode: "text" });
      await h.userSays("u1", "My first name is Maria.");
      await h.ev({ type: "conversation.item.deleted", item_id: "u1" });
      const id = textItem(h)!;
      await sleep(3100);
      await h.c.idle();
      expect(h.turn("u1")).toMatchObject({ textReplace: "failed", reason: "text_replace_failed:create_timeout" });
      expect(h.creates()).toHaveLength(1); // the clarify
      await h.ev({ type: "conversation.item.added", item: { id, type: "message", role: "user" } });
      expect(h.sent.at(-1)).toMatchObject({ type: "conversation.item.delete", item_id: id });
    }, 10_000);

    it("newer speech during the replacement: no response until it is decided, then one for the newest", async () => {
      const h = await harness({ inputMode: "text" });
      await h.userSays("u1", "Hello.");
      await h.commit("u2");
      await h.ev({ type: "conversation.item.deleted", item_id: "u1" });
      await h.ev({ type: "conversation.item.added", item: { id: textItem(h), type: "message", role: "user" } });
      expect(h.creates()).toHaveLength(0); // u2 still pending
      await h.transcript("u2", "");
      expect(h.creates()).toHaveLength(1);
    });

    it("session end during the replacement sends nothing further", async () => {
      const h = await harness({ inputMode: "text" });
      await h.userSays("u1", "My first name is Maria.");
      h.c.close();
      const n = h.sent.length;
      await h.ev({ type: "conversation.item.deleted", item_id: "u1" });
      expect(h.sent.length).toBe(n);
    });
  });

  describe("no speech before the proposal (forced tool call)", () => {
    it("a name statement forces propose_answers for that response", async () => {
      const h = await harness();
      await h.userSays("u1", "My first name is Surbhi, S-U-R-B-H-I.");
      expect(h.creates()[0]!.response).toEqual({ tool_choice: { type: "function", name: "propose_answers" } });
      expect(h.turn("u1").forcedPropose).toBe(true);
    });

    it.each(["Hello.", "Great, now let's start.", "Wait.", "Priya."])("%j is not forced (model decides)", async (t) => {
      const h = await harness();
      await h.userSays("u1", t);
      expect(h.creates()[0]!.response).toBeUndefined();
    });

    it("confirming the pending name ('Yes, it's Maria') is not forced into a new proposal", async () => {
      const h = await harness();
      await nameReadBack(h);
      await h.userSays("u2", "Yes, it's Maria.");
      expect(h.creates().at(-1)!.response).toBeUndefined();
    });

    it("a spelled correction while a proposal is pending is forced", async () => {
      const h = await harness();
      await nameReadBack(h);
      await h.userSays("u2", "No, it's Marie, M-A-R-I-E.");
      expect(h.creates().at(-1)!.response).toEqual({ tool_choice: { type: "function", name: "propose_answers" } });
    });

    it("the misheard spoken form is recorded as the user's spelling, with raw evidence kept", async () => {
      const h = await harness();
      await h.userSays("u1", "My name is Surpi, spelled S-U-R-B-H-I.");
      await h.respond("r1", [h.fnCall("propose_answers", propose(0, "Surpi"), "call_p")]);
      expect(h.outputs().at(-1)).toMatchObject({ ok: true, data: { proposals: [{ value: "Surbhi", spelled: "S-U-R-B-H-I" }], note: expect.stringContaining("spelled") } });
      expect((await h.state()).answers[FIRST_NAME]!.proposed).toMatchObject({ value: "Surbhi", evidence: { source: "spelled", spoken: "Surpi", spelled: "SURBHI", overrodeModelValue: true } });
    });
  });

  it("after two failed name attempts the tool result offers typed input", async () => {
    const h = await harness();
    await h.userSays("u1", "Great, now let's start.");
    await h.respond("r1", [h.fnCall("propose_answers", propose(0, "Scott"), "c1")]);
    expect(h.outputs().at(-1)).toMatchObject({ ok: false, code: "PROPOSAL_NOT_SUPPORTED" });
    expect(h.outputs().at(-1)!.offerTypedInput).toBeUndefined();
    await h.respond("r2", [h.say("Sorry, could you repeat your name?")]);
    await h.userSays("u2", "I'm ready.");
    await h.respond("r3", [h.fnCall("propose_answers", propose(0, "Brittany"), "c2")]);
    expect(h.outputs().at(-1)).toMatchObject({ ok: false, offerTypedInput: true });
    expect(String(h.outputs().at(-1)!.message)).toContain("type the name");
  });

  it("session cleanup: after close nothing is sent and timers are cleared", async () => {
    const h = await harness();
    await h.commit("u1");
    h.c.close();
    const before = h.sent.length;
    await h.transcript("u1", "Maria.");
    await sleep(WAIT * 2);
    await h.c.idle();
    h.c.requestGreeting();
    expect(h.sent.length).toBe(before);
  });

  it("diagnostics are metadata only (no transcript text)", async () => {
    const h = await harness();
    await h.userSays("u1", "My first name is Maria.", { min: 0.9 });
    const json = JSON.stringify({ turns: h.c.inputTurns(), timeline: h.c.timeline });
    expect(json).not.toContain("Maria");
    expect(h.turn("u1")).toMatchObject({ turnId: "turn_1", decision: "accepted", speechMs: 1200, minTokenProb: 0.9 });
  });
});

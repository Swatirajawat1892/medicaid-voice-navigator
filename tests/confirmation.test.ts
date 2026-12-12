import { describe, expect, it } from "vitest";
import { confirmArgs, FIRST_NAME, proposalIdOf, proposeArgs, setup, utterance } from "./helpers";

async function proposed() {
  const t = await setup();
  const p = await t.run("propose_answers", proposeArgs(0), { userTurnSeq: 1, turnId: "turn_1" });
  return { ...t, proposalId: proposalIdOf(p.result) };
}

describe("confirm_answers policy", () => {
  it("commits the exact proposal after delivered read-back and a later user reply", async () => {
    const t = await proposed();
    await t.present("delivered", 1, 1); // read-back response started at v1, played fully during turn 1
    const { result } = await t.run("confirm_answers", confirmArgs(1, t.proposalId), { userTurnSeq: 2, turnId: "turn_2" });
    expect(result).toMatchObject({ ok: true, version: 2 });
    const s = await t.state();
    expect(s.answers[FIRST_NAME]).toMatchObject({ status: "confirmed", proposed: null, confirmed: { value: "Maria", proposalId: t.proposalId } });
  });

  it("rejects confirmation before the value was read back", async () => {
    const t = await proposed();
    const { result } = await t.run("confirm_answers", confirmArgs(1, t.proposalId), { userTurnSeq: 2 });
    expect(result).toMatchObject({ ok: false, code: "CONFIRMATION_NOT_PRESENTED" });
    expect((await t.state()).answers[FIRST_NAME]!.status).toBe("proposed");
  });

  it("rejects confirmation in the same turn as the read-back (no user reply yet)", async () => {
    const t = await proposed();
    await t.present("delivered", 1, 1);
    const { result } = await t.run("confirm_answers", confirmArgs(1, t.proposalId), { userTurnSeq: 1 });
    expect(result).toMatchObject({ ok: false, code: "CONFIRMATION_REQUIRES_USER_REPLY" });
  });

  it("ignores responses that began before the proposal existed", async () => {
    const t = await proposed();
    await t.present("delivered", 0, 1); // response started at v0 could not have read back the v1 proposal
    const { result } = await t.run("confirm_answers", confirmArgs(1, t.proposalId), { userTurnSeq: 2 });
    expect(result).toMatchObject({ ok: false, code: "CONFIRMATION_NOT_PRESENTED" });
  });

  it("rejects a wrong or superseded proposal ID (ambiguous confirmation)", async () => {
    const t = await proposed();
    await t.run("propose_answers", proposeArgs(1, "Marta"), { userTurnSeq: 2 });
    await t.present("delivered", 2, 2);
    const { result } = await t.run("confirm_answers", confirmArgs(2, t.proposalId), { userTurnSeq: 3 });
    expect(result).toMatchObject({ ok: false, code: "PROPOSAL_NOT_CURRENT" });
  });

  it("rejects duplicate field entries in one confirmation", async () => {
    const t = await proposed();
    await t.present("delivered", 1, 1);
    const { result } = await t.run(
      "confirm_answers",
      { expectedVersion: 1, confirmations: [{ proposalId: t.proposalId, fieldId: FIRST_NAME }, { proposalId: t.proposalId, fieldId: FIRST_NAME }] },
      { userTurnSeq: 2 },
    );
    expect(result).toMatchObject({ ok: false, code: "AMBIGUOUS_REQUEST" });
  });

  it("rejects a stale version on confirmation", async () => {
    const t = await proposed();
    await t.present("delivered", 1, 1);
    const { result } = await t.run("confirm_answers", confirmArgs(0, t.proposalId), { userTurnSeq: 2 });
    expect(result).toMatchObject({ ok: false, code: "STALE_VERSION", currentVersion: 1 });
  });

  it("does not allow a new proposal to overwrite a confirmed answer", async () => {
    const t = await proposed();
    await t.present("delivered", 1, 1);
    await t.run("confirm_answers", confirmArgs(1, t.proposalId), { userTurnSeq: 2 });
    const { result } = await t.run("propose_answers", proposeArgs(2, "Marta"), { userTurnSeq: 3 });
    expect(result).toMatchObject({ ok: false, code: "ALREADY_CONFIRMED" });
    expect((await t.state()).answers[FIRST_NAME]!.confirmed!.value).toBe("Maria");
  });

  it("a duplicate confirm replays without a second version bump", async () => {
    const t = await proposed();
    await t.present("delivered", 1, 1);
    await t.run("confirm_answers", confirmArgs(1, t.proposalId), { userTurnSeq: 2 }, "call_c");
    const again = await t.run("confirm_answers", confirmArgs(1, t.proposalId), { userTurnSeq: 2 }, "call_c");
    expect(again.result).toMatchObject({ ok: true, replayed: true, version: 2 });
    expect((await t.state()).version).toBe(2);
  });
});

describe("interruption correctness", () => {
  it("an interrupted read-back cannot be confirmed (E13)", async () => {
    const t = await proposed();
    await t.present("interrupted", 1, 1);
    const { result } = await t.run("confirm_answers", confirmArgs(1, t.proposalId), { userTurnSeq: 2 });
    expect(result).toMatchObject({ ok: false, code: "CONFIRMATION_PROMPT_INTERRUPTED" });
    expect((await t.state()).answers[FIRST_NAME]!.status).toBe("proposed");
  });

  it("a later interruption fences a previously delivered read-back", async () => {
    const t = await proposed();
    await t.present("delivered", 1, 1);
    await t.present("interrupted", 1, 2);
    const { result } = await t.run("confirm_answers", confirmArgs(1, t.proposalId), { userTurnSeq: 3 });
    expect(result).toMatchObject({ ok: false, code: "CONFIRMATION_PROMPT_INTERRUPTED" });
  });

  it("re-asking after an interruption makes confirmation possible again", async () => {
    const t = await proposed();
    await t.present("interrupted", 1, 1);
    await t.present("delivered", 1, 2);
    const { result } = await t.run("confirm_answers", confirmArgs(1, t.proposalId), { userTurnSeq: 3 });
    expect(result.ok).toBe(true);
  });

  it("a call from a turn superseded by new user speech is not applied", async () => {
    const t = await proposed();
    await t.present("delivered", 1, 1);
    const { result } = await t.run("confirm_answers", confirmArgs(1, t.proposalId), { userTurnSeq: 2, stale: true });
    expect(result).toMatchObject({ ok: false, code: "STALE_TURN" });
    expect((await t.state()).answers[FIRST_NAME]!.status).toBe("proposed");
  });

  it("a stale proposal is not applied either", async () => {
    const t = await setup();
    const { result } = await t.run("propose_answers", proposeArgs(0), { stale: true });
    expect(result).toMatchObject({ ok: false, code: "STALE_TURN" });
    expect((await t.state()).version).toBe(0);
  });

  it("interruption never rolls back a committed answer", async () => {
    const t = await proposed();
    await t.present("delivered", 1, 1);
    await t.run("confirm_answers", confirmArgs(1, t.proposalId), { userTurnSeq: 2 });
    await t.present("interrupted", 2, 2);
    const s = await t.state();
    expect(s.answers[FIRST_NAME]).toMatchObject({ status: "confirmed", confirmed: { value: "Maria" } });
    expect(s.version).toBe(2);
  });
});

describe("confirmation evidence (TASK-002.1)", () => {
  it("a negative reply never confirms", async () => {
    const t = await proposed();
    await t.present("delivered", 1, 1);
    const { result, event } = await t.run("confirm_answers", confirmArgs(1, t.proposalId), { userTurnSeq: 2 }, "c_neg", {
      kind: "utterances",
      turns: [utterance(2, "No, that's wrong.")],
    });
    expect(result).toMatchObject({ ok: false, code: "CONFIRMATION_NOT_AFFIRMATIVE", reason: "negation" });
    expect(event.evidence).toBe("utterances:negative:negation");
    expect((await t.state()).answers[FIRST_NAME]!.status).toBe("proposed");
  });

  it.each(["Okay.", "Mm-hmm.", "Maria?", "Hmm, let me think.", "Sure."])("an ambiguous reply %j is uncertain, not a confirmation", async (said) => {
    const t = await proposed();
    await t.present("delivered", 1, 1);
    const { result } = await t.run("confirm_answers", confirmArgs(1, t.proposalId), { userTurnSeq: 2 }, "c_amb", {
      kind: "utterances",
      turns: [utterance(2, said)],
    });
    expect(result).toMatchObject({ ok: false, code: "CONFIRMATION_EVIDENCE_UNCERTAIN" });
  });

  it("a missing transcript is uncertain (request fresh or on-screen confirmation)", async () => {
    const t = await proposed();
    await t.present("delivered", 1, 1);
    const { result } = await t.run("confirm_answers", confirmArgs(1, t.proposalId), { userTurnSeq: 2 }, "c_miss", {
      kind: "utterances",
      turns: [utterance(2, null, "missing")],
    });
    expect(result).toMatchObject({ ok: false, code: "CONFIRMATION_EVIDENCE_UNCERTAIN", reason: "transcript_unavailable" });
  });

  it("only user words after the read-back count", async () => {
    const t = await proposed();
    await t.present("delivered", 1, 2); // read-back delivered during turn 2
    const { result } = await t.run("confirm_answers", confirmArgs(1, t.proposalId), { userTurnSeq: 3 }, "c_old", {
      kind: "utterances",
      turns: [utterance(2, "Yes."), utterance(3, "Hmm.")], // the "Yes" predates the read-back
    });
    expect(result).toMatchObject({ ok: false, code: "CONFIRMATION_EVIDENCE_UNCERTAIN" });
  });

  it("no model-provided flag can stand in for evidence (none supplied => uncertain)", async () => {
    const t = await proposed();
    await t.present("delivered", 1, 1);
    const { result } = await t.execute({
      scope: t.scope,
      toolName: "confirm_answers",
      rawArguments: { ...confirmArgs(1, t.proposalId), userConfirmed: true },
      toolCallId: "c_flag",
      turn: { turnId: "turn_2", responseId: "r", userTurnSeq: 2, stale: false },
    });
    expect(result).toMatchObject({ ok: false, code: "INVALID_ARGUMENTS" }); // unknown key rejected by the strict schema
    const { result: noEvidence } = await t.execute({
      scope: t.scope,
      toolName: "confirm_answers",
      rawArguments: confirmArgs(1, t.proposalId),
      toolCallId: "c_none",
      turn: { turnId: "turn_2", responseId: "r", userTurnSeq: 2, stale: false },
    });
    expect(noEvidence).toMatchObject({ ok: false, code: "CONFIRMATION_EVIDENCE_UNCERTAIN", reason: "no_evidence" });
  });

  it("on-screen confirmation is explicit and does not need a spoken read-back", async () => {
    const t = await proposed(); // not presented
    const { result, event } = await t.run("confirm_answers", confirmArgs(1, t.proposalId), { userTurnSeq: 1 }, "ui_1", { kind: "ui_click" });
    expect(result).toMatchObject({ ok: true, version: 2 });
    expect(event.evidence).toBe("ui_click:affirmative:ui_click");
  });

  it("on-screen confirmation still requires the current proposal and version", async () => {
    const t = await proposed();
    const wrong = await t.run("confirm_answers", confirmArgs(1, "prop_other"), {}, "ui_2", { kind: "ui_click" });
    expect(wrong.result).toMatchObject({ ok: false, code: "PROPOSAL_NOT_CURRENT" });
    const stale = await t.run("confirm_answers", confirmArgs(0, t.proposalId), {}, "ui_3", { kind: "ui_click" });
    expect(stale.result).toMatchObject({ ok: false, code: "STALE_VERSION" });
  });
});

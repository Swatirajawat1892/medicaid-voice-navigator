import { describe, expect, it } from "vitest";
import { confirmArgs, FIRST_NAME, proposalIdOf, proposeArgs, setup } from "./helpers";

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

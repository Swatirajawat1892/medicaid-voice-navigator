import { describe, expect, it } from "vitest";
import { AccessEndedError } from "@/core/voice/conversation";
import { syntheticHousehold } from "@forms/ohio-medicaid/2025-11/synthetic-application";
import { confirmationPlan } from "@forms/ohio-medicaid/2025-11/confirmation";
import { memoryApplication, talk } from "./talk";
import { goTo } from "./walk";

/** TASK-INT-001. A group is saved with one command per answer. What can go wrong between them. SYNTHETIC data. */
const PAY = "employment.gross_pay", OFTEN = "employment.pay_frequency";
async function readBack() {
  const { scenario, ids } = syntheticHousehold();
  const app = memoryApplication(scenario.state);
  const job = app.onScreen({ type: "add_record", groupId: "employment", parentId: ids.maria }).recordId!;
  const address = { fieldId: "employment.employer_name", recordId: job };
  app.onScreen({ type: "confirm", address, candidateId: app.onScreen({ type: "propose", address, raw: "Green Garden" }).candidateId! });
  const t = await goTo(await talk(app, confirmationPlan), `${job}/${PAY}`);
  t.speaks();
  await t.says("900 dollars before taxes.");
  await t.calls("propose_answer", { value: "900" });
  t.speaks();
  await t.says("Every two weeks.");
  await t.calls("propose_answer", { value: "biweekly" });
  expect(t.now()).toContain("pay of $900 before taxes; and paid biweekly");
  const confirmed = () => [app.answer(PAY, job).confirmed !== null, app.answer(OFTEN, job).confirmed !== null];
  /** Runs `then` right before the nth confirm command reaches the database. */
  const before = (n: number, then: () => void) => { const execute = app.port.execute; let i = 0; app.port.execute = async (c, o) => { if (c.type === "confirm" && ++i === n) then(); return execute(c, o); }; };
  const edit = (fieldId: string, raw: unknown) => app.onScreen({ type: "propose", address: { fieldId, recordId: job }, raw });
  const elsewhere = () => app.onScreen({ type: "set_aside", address: { fieldId: "applicant.suffix", recordId: null }, as: "deferred" });
  /** Nothing in the reply may claim more than the database has. */
  const honest = () => {
    const [pay, often] = confirmed();
    const claim = /CONFIRMED and saved: ([^\n]*)/.exec(t.reply.instructions)?.[1] ?? "";
    expect(claim.includes("$900"), claim).toBe(Boolean(pay && claim));
    if (!often) expect(claim).not.toMatch(/biweekly/i);
    if (pay) expect(t.reply.instructions).not.toMatch(/Nothing was recorded/);
  };
  return { app, job, t, confirmed, before, edit, elsewhere, honest };
}
const confirms = (t: Awaited<ReturnType<typeof readBack>>["t"]) => t.app.s.commands.filter((c) => c.type === "confirm" && "address" in c && c.address.fieldId.startsWith("employment.") && c.address.fieldId !== "employment.employer_name").length;

describe("a group that was read back completely", () => {
  it("1. one yes confirms all of it", async () => {
    const x = await readBack();
    x.t.speaks();
    await x.t.says("Yes.");
    expect(x.confirmed()).toEqual([true, true]);
    x.honest();
  });
  it("2. a candidate that changed before the yes: none is confirmed", async () => {
    const x = await readBack();
    x.t.speaks();
    x.edit(OFTEN, "weekly");
    await x.t.says("Yes.");
    expect(x.confirmed()).toEqual([false, false]);
    expect(x.t.now()).toContain("paid weekly");
  });
  it("3. an edit on screen between the two commands: the second is refused, read again, and nothing else is claimed", async () => {
    const x = await readBack();
    x.t.speaks();
    x.before(2, () => x.edit(OFTEN, "weekly"));
    await x.t.says("Yes.");
    expect(x.confirmed()).toEqual([true, false]);
    expect(x.app.answer(OFTEN, x.job).candidate?.value).toBe("weekly");
    x.honest();
    x.t.speaks();
    await x.t.says("Yes.");
    expect(x.app.answer(OFTEN, x.job).confirmed?.value).toBe("weekly");
  });
  it("4. the second command is not saved: only the first is called confirmed, the other stays pending", async () => {
    const x = await readBack();
    x.t.speaks();
    x.before(2, () => { x.app.s.fail = "before"; });
    await x.t.says("Yes.");
    expect(x.confirmed()).toEqual([true, false]);
    x.honest();
    expect(x.app.answer(OFTEN, x.job).candidate).not.toBeNull();
  });
  it("5. the second is saved but its answer is lost: the server finds out and does not repeat it", async () => {
    const x = await readBack();
    x.t.speaks();
    x.before(2, () => { x.app.s.fail = "after"; });
    await x.t.says("Yes.");
    expect(x.confirmed()).toEqual([true, true]);
    expect(confirms(x.t)).toBe(2);
    x.honest();
  });
  it("5b. the first outcome is unclear and the second answer was edited meanwhile: the old yes does not reach the new value", async () => {
    const x = await readBack();
    x.t.speaks();
    const reconcile = x.app.port.reconcile;
    x.before(1, () => { x.app.s.fail = "after"; });
    x.app.port.reconcile = async (id) => { x.app.s.fail = null; x.edit(OFTEN, "weekly"); return reconcile(id); };
    await x.t.says("Yes.");
    expect(x.confirmed()).toEqual([true, false]);
    x.honest();
  });
  it("5c. the first outcome is unclear and something else was edited meanwhile: the rest is read again instead of confirmed at an unseen revision", async () => {
    const x = await readBack();
    x.t.speaks();
    const reconcile = x.app.port.reconcile;
    x.before(1, () => { x.app.s.fail = "after"; });
    x.app.port.reconcile = async (id) => { x.app.s.fail = null; x.elsewhere(); return reconcile(id); };
    await x.t.says("Yes.");
    expect(x.confirmed()).toEqual([true, false]);
    expect(x.t.now()).toMatch(/Is that right\?/);
    x.honest();
  });
  it("6. the connection is lost in between: nothing more is sent before it is known what happened", async () => {
    const x = await readBack();
    x.t.speaks();
    x.before(2, () => { x.app.s.reachable = false; });
    await x.t.says("Yes.");
    expect(x.confirmed()).toEqual([true, false]);
    expect(x.t.now()).toMatch(/not known whether the last answer was saved/);
    expect(x.t.reply.instructions).not.toMatch(/CONFIRMED and saved/);
    x.app.s.reachable = true;
    x.t.speaks();
    await x.t.says("Yes."); // said before the rest was read again
    expect(x.confirmed()).toEqual([true, false]);
    x.t.speaks();
    await x.t.says("Yes.");
    expect(x.confirmed()).toEqual([true, true]);
  });
  it("7. the same yes twice changes nothing more", async () => {
    const x = await readBack();
    x.t.speaks();
    await x.t.says("Yes.");
    const n = x.app.s.commands.length, revision = x.app.s.state.revision;
    await x.t.c.respond(x.t.turns);
    await x.t.says("Yes.");
    expect([x.app.s.commands.length, x.app.s.state.revision]).toEqual([n, revision]);
  });
  it("8. the voice session is replaced in between: what was saved stays, nothing more is sent", async () => {
    const x = await readBack();
    x.t.speaks();
    x.before(2, () => { throw new AccessEndedError(); });
    await expect(x.t.says("Yes.")).rejects.toBeInstanceOf(AccessEndedError);
    expect(x.confirmed()).toEqual([true, false]);
    expect(confirms(x.t)).toBe(1);
  });
  it("9. a correction after the read-back: the yes to the old values is worth nothing for the new one", async () => {
    const x = await readBack();
    x.t.speaks();
    await x.t.says("No, it's every week.");
    await x.t.calls("propose_answer", { value: "weekly" });
    await x.t.says("Yes."); // not read back yet
    expect(x.confirmed()).toEqual([false, false]);
  });
  it("10. another revision before the yes: read again first", async () => {
    const x = await readBack();
    x.t.speaks();
    x.elsewhere();
    await x.t.says("Yes.");
    expect(x.confirmed()).toEqual([false, false]);
    expect(x.t.now()).toContain("Something changed on screen");
  });
  it("11. an interrupted read-back confirms none of it", async () => {
    const x = await readBack();
    x.t.speaks({ outcome: "interrupted" });
    await x.t.says("Yes.");
    expect(x.confirmed()).toEqual([false, false]);
  });
  it.each(["I have for Sample Bakery: pay of $900 before taxes; and paid biweekly. Is that right?", "I have for Daniel: pay of $900 before taxes; and paid biweekly. Is that right?"])("12. read back for another job or person: %s", async (text) => {
    const x = await readBack();
    x.t.speaks({ text });
    await x.t.says("Yes.");
    expect(x.confirmed()).toEqual([false, false]);
  });
  it("a tool call cannot report a partly saved group as confirmed", async () => {
    const x = await readBack();
    x.t.speaks();
    const id = x.t.c.step.kind === "confirm" ? (x.t.c.step as { candidateId: string }).candidateId : "";
    const reconcile = x.app.port.reconcile;
    x.before(1, () => { x.app.s.fail = "after"; });
    x.app.port.reconcile = async (c) => { x.app.s.fail = null; x.edit(OFTEN, "weekly"); return reconcile(c); };
    const { turn } = await import("./fixtures");
    const turns = [...x.t.turns, turn("Yes.", x.t.turns.at(-1)!.userTurnSeq + 1)];
    const r = await x.t.c.execute({ callId: "call_x", name: "confirm_answer", rawArguments: JSON.stringify({ candidate_id: id }), turns, stale: false });
    expect(x.confirmed()).toEqual([true, false]);
    expect(r.ok).toBe(false);
  });
});

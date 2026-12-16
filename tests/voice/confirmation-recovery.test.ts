import { describe, expect, it } from "vitest";
import { classifyAcknowledgement, evaluateEvidence } from "@/core/harness/confirmation-evidence";
import { syntheticHousehold } from "@forms/ohio-medicaid/2025-11/synthetic-application";
import { turn } from "./fixtures";
import { memoryApplication, talk } from "./talk";
import { goTo } from "./walk";

/** TASK-003D.2. One misheard reply must not spoil the next one. The sequences are the ones the owner and the reviewer reported. SYNTHETIC data. */
const IN_HOME = "person.requests_in_home_or_nursing_care";
const RELATION = "person.relationship_to_person_1";
/** A helper; a person is added without answers. */
async function person(name: string) {
  const { scenario } = syntheticHousehold();
  const app = memoryApplication(scenario.state);
  const id = app.onScreen({ type: "add_record", groupId: "household_member", tag: "additional" }).recordId!;
  const set = (fieldId: string, raw: unknown) => { const address = { fieldId, recordId: id }; const p = app.onScreen({ type: "propose", address, raw }); app.onScreen({ type: "confirm", address, candidateId: p.candidateId! }); };
  set("person.first_name", name);
  set("person.wants_health_coverage", "yes");
  const t = await talk(app);
  // Straight to this person, instead of through everybody else's questions.
  await t.says(`Can we go on with ${name}?`);
  await t.calls("select_record", { person: name });
  return { app, id, t };
}
async function emilyInHomeCare() {
  const { app, id, t } = await person("Emily");
  await goTo(t, `${id}/${IN_HOME}`);
  t.speaks();
  await t.says("No.");
  expect(t.line()).toBe("I have: Emily is not requesting in-home care or nursing home care. Is that right?");
  return { app, t, answer: () => app.answer(IN_HOME, id) };
}
async function juneDaughter() {
  const { app, id, t } = await person("June");
  await goTo(t, `${id}/${RELATION}`);
  t.speaks();
  await t.says("She is my daughter.");
  await t.calls("propose_answer", { value: "daughter" });
  expect(t.line()).toBe("How is June related to you? I have daughter. Is that right?");
  return { app, t, answer: () => app.answer(RELATION, id) };
}

describe("the owner's stuck confirmations", () => {
  it.each([
    ["Emily, in-home care", emilyInHomeCare, "Emily is not requesting in-home care or nursing home care", false],
    ["June, daughter", juneDaughter, "How is June related to you? I have daughter", "daughter"],
  ] as const)("%s: after a misheard reply the value is read again, with the reason, and a plain yes confirms it", async (_, start, statement, value) => {
    for (const misheard of ["Is that is right?", "He started.", "Yes, that is right, is it?"]) {
      const { t, answer } = await start();
      t.speaks();
      await t.says(misheard);
      expect(answer().confirmed, misheard).toBeNull();
      expect(t.now()).toMatch(/^Say exactly: "(?:I wasn't sure if that was a yes|I heard more than a yes or no|I didn't hear a clear yes or no)\./);
      expect(t.now()).toContain(`${statement}. Is that right?`);
      expect(t.now()).not.toMatch(/right, yes or no/);
      t.speaks();
      await t.says("Yes.");
      expect(answer().confirmed?.value, misheard).toBe(value);
    }
  });
  it.each(["Yes, that is right.", "Yes, it is right.", "Yes, that's right, let's proceed.", "Yes, that is right. Let's proceed.", "Yes, she is my daughter.", "Yeah, June is my daughter."])("June: %s is a yes at once", async (said) => {
    const { t, answer } = await juneDaughter();
    t.speaks();
    await t.says(said);
    expect(answer().confirmed?.value).toBe("daughter");
  });
  it.each(["Yes, she is not requesting it.", "Yes, Emily is not requesting in-home care.", "Yes, she isn't."])("Emily: %s agrees with the negative statement", async (said) => {
    const { t, answer } = await emilyInHomeCare();
    t.speaks();
    await t.says(said);
    expect(answer().confirmed?.value, said).toBe(false);
  });
  it.each(["Yes, but she is my sister.", "Yes, she is my sister.", "Yes? No.", "Yes, that's not right.", "Yes, that is wrong.", "Yes, my brother is coming tomorrow.", "Yes, maybe.", "Yes, wait.", "She is my daughter.", "Yes, is it?"])("June: %s is not taken for a yes although it may contain one", async (said) => {
    const { t, answer } = await juneDaughter();
    t.speaks();
    await t.says(said);
    expect(answer().confirmed).toBeNull();
  });
});

describe("a yes where an answer is needed (found in the live evaluation)", () => {
  it("is never recorded as the answer, neither by the server nor by the model", async () => {
    const { app, id, t } = await person("June");
    await goTo(t, `${id}/${RELATION}`);
    t.speaks();
    await t.says("Yes.");
    expect(t.line()).toBe("I need a bit more than a yes or no here. How is June related to you?");
    for (const value of ["yes", "Yes."]) expect(await t.calls("propose_answer", { value })).toMatchObject({ ok: false, code: "NOT_WHAT_WAS_SAID" });
    expect(app.answer(RELATION, id).candidate).toBeNull();
    t.speaks();
    await t.says("She is my daughter.");
    expect(await t.calls("propose_answer", { value: "daughter" })).toMatchObject({ ok: true });
  });
});

describe("an attempt", () => {
  it("has a number, its candidate, its turns and a retry count in the diagnostics, and no words", async () => {
    const { t } = await juneDaughter();
    t.speaks();
    await t.says("He started.");
    t.speaks();
    await t.says("Yes.");
    const e = t.events.filter((x) => x.kind === "confirmation");
    expect(e.map((x) => [x.code, x.reason, x.attempt, x.retry, x.readBack])).toEqual([["UNCERTAIN", "no_clear_yes", 1, 0, "delivered"], ["AFFIRMED", "affirmative", 2, 1, "delivered"]]);
    expect(e[0]!.candidates).toBe(e[1]!.candidates);
    expect([e[0]!.turns, e[1]!.turns]).toEqual(["3-3", "4-4"]);
    expect(JSON.stringify(t.events)).not.toMatch(/daughter|June|started/i);
  });
  it("combines one reply that was split by a pause, and counts a no in any part of it", () => {
    const e = (...s: string[]) => evaluateEvidence({ kind: "utterances", turns: s.map((x, i) => turn(x, i + 1)) }, 0).verdict;
    expect([e("Yes,", "that's right."), e("Yes.", "No, wait."), e("No.", "That's wrong.")]).toEqual(["affirmative", "negative", "negative"]);
  });
  it("an interrupted new read-back starts no attempt: the yes after it does not count", async () => {
    const { t, answer } = await juneDaughter();
    t.speaks();
    await t.says("He started.");
    t.speaks({ outcome: "interrupted" });
    await t.says("Yes.");
    expect(answer().confirmed).toBeNull();
    t.speaks();
    await t.says("Yes.");
    expect(answer().confirmed?.value).toBe("daughter");
  });
  it("a change on screen of something else also needs a new read-back, and says so", async () => {
    const { app, t, answer } = await juneDaughter();
    t.speaks();
    app.onScreen({ type: "set_aside", address: { fieldId: "applicant.suffix", recordId: null }, as: "deferred" });
    await t.says("Yes.");
    expect(answer().confirmed).toBeNull();
    expect(t.now()).toContain("Something changed on screen, so I need to check once more.");
    t.speaks();
    await t.says("Yes.");
    expect(answer().confirmed?.value).toBe("daughter");
  });
  it("a new value replaces the candidate; the earlier read-back is worth nothing for it", async () => {
    const { t, answer } = await juneDaughter();
    t.speaks();
    await t.says("No, she is my niece.");
    await t.calls("propose_answer", { value: "niece" });
    await t.says("Yes."); // the new value was not heard yet
    expect(answer().confirmed).toBeNull();
    t.speaks();
    await t.says("Yes.");
    expect(answer().confirmed?.value).toBe("niece");
  });
  it("after three read-backs without a yes or no it stops asking, keeps the candidate for a button, and goes on", async () => {
    const { t, answer, app } = await juneDaughter();
    for (let i = 0; i < 3; i++) {
      t.speaks();
      await t.says("He started.");
    }
    expect(answer()).toMatchObject({ confirmed: null, candidate: { value: "daughter" } });
    expect(t.now()).toMatch(/First say .*"Say"/);
    expect(t.reply.instructions).toMatch(/kept but is not confirmed.*button/);
    expect(t.c.snapshot().confirmOnScreen).toHaveLength(1);
    const key = t.c.snapshot().confirmOnScreen[0]!;
    expect(t.c.snapshot().key).not.toBe(key);
    const f = app.view().sections.flatMap((s) => s.groups).flatMap((g) => g.records).flatMap((r) => r.fields).find((x) => x.key === key)!;
    app.onScreen({ type: "confirm", address: f.address, candidateId: f.pending!.candidateId });
    await t.c.refresh();
    expect(t.c.snapshot().confirmOnScreen).toEqual([]);
  });
  it("is never called confirmed before it is saved", async () => {
    const { t, answer } = await juneDaughter();
    t.speaks();
    t.app.s.fail = "before";
    await t.says("Yes.");
    expect(answer().confirmed).toBeNull();
    expect(t.reply.instructions).not.toMatch(/CONFIRMED and saved/);
    expect(t.now()).toMatch(/could NOT be saved/);
  });
  it("without a statement the general rule stays as strict as before", () => {
    expect([classifyAcknowledgement("Yes, she is my daughter.").verdict, classifyAcknowledgement("Yes, my brother is coming tomorrow").verdict, classifyAcknowledgement("Yes, that is right. Let's proceed.").verdict]).toEqual(["uncertain", "uncertain", "affirmative"]);
  });
});

import { describe, expect, it } from "vitest";
import { syntheticHousehold } from "@forms/ohio-medicaid/2025-11/synthetic-application";
import { memoryApplication, talk } from "./talk";
import { goTo } from "./walk";

/** TASK-INT-001. Cases of the integration checklist that no earlier test covers. SYNTHETIC data. */
const HOME = "applicant.home_address", FIRST = "applicant.first_name";
const WHOLE = { line1: "100 Sample Street", city: "Columbus", state: "Ohio", zip: "43004" };
const address = { fieldId: HOME, recordId: null };
async function asked(key: string, app = memoryApplication()) {
  const t = await goTo(await talk(app), key);
  t.speaks();
  return t;
}
async function read() {
  const t = await asked(HOME);
  await t.says("100 Sample Street, Columbus, Ohio, 43004.");
  await t.calls("propose_answer", { value: WHOLE });
  return t;
}
const relation = async () => {
  const { scenario } = syntheticHousehold();
  const app = memoryApplication(scenario.state);
  const id = app.onScreen({ type: "add_record", groupId: "household_member", tag: "additional" }).recordId!;
  for (const [fieldId, raw] of [["person.first_name", "June"], ["person.wants_health_coverage", "yes"]] as const) { const at = { fieldId, recordId: id }; app.onScreen({ type: "confirm", address: at, candidateId: app.onScreen({ type: "propose", address: at, raw }).candidateId! }); }
  const t = await talk(app);
  await t.says("Can we go on with June?");
  await t.calls("select_record", { person: "June" });
  await goTo(t, `${id}/person.relationship_to_person_1`);
  t.speaks();
  await t.says("She is my daughter.");
  await t.calls("propose_answer", { value: "daughter" });
  return { t, app, answer: () => app.answer("person.relationship_to_person_1", id), at: { fieldId: "person.relationship_to_person_1", recordId: id } };
};

describe("confirmation", () => {
  it("the retry limit is the end: more yes confirm nothing that was left for the screen, and nothing else", async () => {
    const { t, answer } = await relation();
    for (let i = 0; i < 3; i++) { t.speaks(); await t.says("He started."); }
    const revision = t.app.s.state.revision;
    for (let i = 0; i < 2; i++) await t.says("Yes.");
    expect(answer()).toMatchObject({ confirmed: null, candidate: { value: "daughter" } });
    expect(t.app.s.state.revision).toBe(revision);
  });
  it("confirmed on screen while it is being read back: the conversation goes on, and the spoken yes does nothing more", async () => {
    const { t, app, answer, at } = await relation();
    t.speaks({ outcome: "none" }); // still playing
    app.onScreen({ type: "confirm", address: at, candidateId: answer().candidate!.candidateId });
    expect(await t.c.noticeChange()).toBe("obsolete");
    const revision = app.s.state.revision;
    await t.says("Yes.");
    expect([app.s.state.revision, answer().confirmed?.value]).toEqual([revision, "daughter"]);
    expect(t.events.filter((e) => e.kind === "question" && e.status === "confirmed_on_screen")).toMatchObject([{ fieldId: at.fieldId }]);
  });
  it("a yes after a read-back with another value confirms nothing", async () => {
    const { t, answer } = await relation();
    t.speaks({ text: "How is June related to you? I have niece. Is that right?" });
    await t.says("Yes, that's right.");
    expect(answer().confirmed).toBeNull();
  });
  it("a clear no, then the right answer, then a yes", async () => {
    const { t, answer } = await relation();
    t.speaks();
    await t.says("No.");
    expect(answer().candidate).toBeNull();
    t.speaks();
    await t.says("She is my niece.");
    await t.calls("propose_answer", { value: "niece" });
    t.speaks();
    await t.says("Yes, that's right. Let's proceed.");
    expect(answer().confirmed?.value).toBe("niece");
  });
});

describe("addresses", () => {
  it("a county that was said is part of it", async () => {
    const t = await asked(HOME);
    await t.says("100 Sample Street, Columbus, Ohio, 43004, Franklin County.");
    await t.calls("propose_answer", { value: { ...WHOLE, county: "Franklin" } });
    expect(t.now()).toContain("Franklin County");
    t.speaks();
    await t.says("Yes.");
    expect(t.app.answer(HOME).confirmed?.value).toMatchObject({ county: "Franklin" });
  });
  it("a yes while a required part is missing confirms nothing", async () => {
    const t = await asked(HOME);
    await t.says("100 Sample Street, Columbus, Ohio.");
    await t.calls("propose_answer", { value: { line1: "100 Sample Street", city: "Columbus", state: "OH" } });
    for (let i = 0; i < 2; i++) { t.speaks(); await t.says("Yes."); }
    expect(t.app.answer(HOME)).toMatchObject({ candidate: null, confirmed: null });
  });
  it("an interrupted read-back of the whole address confirms nothing", async () => {
    const t = await read();
    t.speaks({ outcome: "interrupted" });
    await t.says("Yes.");
    expect(t.app.answer(HOME).confirmed).toBeNull();
    t.speaks();
    await t.says("Yes.");
    expect(t.app.answer(HOME).confirmed?.value).toMatchObject({ zip: "43004" });
  });
  it("a corrected ZIP code in two pieces keeps the other parts", async () => {
    const t = await read();
    t.speaks();
    await t.says("No, the ZIP code is wrong.");
    t.speaks();
    await t.says("Four three zero.");
    t.speaks();
    await t.says("Zero five.");
    expect(t.app.answer(HOME).candidate?.value).toMatchObject({ line1: "100 Sample Street", city: "Columbus", zip: "43005" });
  });
  it("typed on screen while parts are being collected: the typed address counts, the spoken parts are forgotten", async () => {
    const t = await asked(HOME);
    await t.says("100 Sample Street, Columbus.");
    await t.calls("propose_answer", { value: { line1: "100 Sample Street", city: "Columbus" } });
    const p = t.app.onScreen({ type: "propose", address, raw: { line1: "7 Test Road", city: "Dayton", state: "OH", zip: "45402" } });
    t.app.onScreen({ type: "confirm", address, candidateId: p.candidateId! });
    t.speaks();
    await t.says("Ohio, 43004.");
    expect(t.app.answer(HOME)).toMatchObject({ candidate: null, confirmed: { value: { line1: "7 Test Road", zip: "45402" } } });
    expect(t.c.snapshot().key).not.toBe(HOME);
  });
  it("the call ends with parts missing: nothing incomplete was saved, and the next call asks for the address from the start", async () => {
    const t = await asked(HOME);
    await t.says("100 Sample Street, Columbus.");
    await t.calls("propose_answer", { value: { line1: "100 Sample Street", city: "Columbus" } });
    expect(t.app.answer(HOME)).toMatchObject({ candidate: null, confirmed: null });
    const later = await goTo(await talk(t.app), HOME);
    later.speaks();
    await later.says("Ohio, 43004.");
    await later.calls("propose_answer", { value: { state: "OH", zip: "43004" } });
    expect(later.now()).toContain("street address");
  });
});

it("more than one open value: a yes is only ever about the one that was read back", async () => {
  const t = await asked(FIRST);
  await t.says("Emily.");
  await t.calls("propose_answer", { value: "Emily" });
  t.app.onScreen({ type: "propose", address: { fieldId: "applicant.last_name", recordId: null }, raw: "Sample" });
  t.speaks();
  await t.says("Yes."); // the revision is new: read again
  t.speaks();
  await t.says("Yes.");
  expect([t.app.answer(FIRST).confirmed?.value, t.app.answer("applicant.last_name").confirmed]).toEqual(["Emily", null]);
});

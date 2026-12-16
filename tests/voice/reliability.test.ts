import { describe, expect, it } from "vitest";
import { syntheticHousehold } from "@forms/ohio-medicaid/2025-11/synthetic-application";
import { memoryApplication, talk } from "./talk";

/** TASK-003D.1. A wrong read-back, the wrong person or doubtful speech never ends in a saved answer. SYNTHETIC data. */
const family = () => { const { scenario, ids } = syntheticHousehold(); return { app: memoryApplication(scenario.state), ids, scenario }; };
type Talk = Awaited<ReturnType<typeof talk>>;
async function at(t: Talk, k: string) {
  for (let i = 0; i < 80 && t.c.snapshot().key !== k; i++) {
    const s = t.c.step;
    if (s.kind === "done") throw new Error(`never reached ${k}`);
    t.app.onScreen("field" in s ? { type: "set_aside", address: s.field.address, as: "deferred" } : { type: "set_collection", groupId: s.group.groupId, status: "deferred" });
    await t.c.refresh();
  }
  return t.repeats();
}
const ADDRESS = { line1: "100 Sample Street", city: "Columbus", state: "OH", zip: "43004" };

describe("a yes after a wrong or incomplete read-back confirms nothing", () => {
  const cases: [string, (t: Talk) => Promise<[string, string | null]>, string[], string][] = [
    ["somebody else's answer", async (t) => {
      const daniel = t.view().people[1]!.recordId;
      t.app.onScreen({ type: "propose", address: { fieldId: "person.wants_health_coverage", recordId: daniel }, raw: "yes" });
      await t.says("Change Daniel's health coverage.");
      await at(t, `${daniel}/person.wants_health_coverage`);
      return ["person.wants_health_coverage", daniel];
    }, ["I have: Maria does want health coverage. Is that right?", "I have: you do want health coverage. Is that right?", "I have: Daniel does not want health coverage. Is that right?"], "I have: Daniel does want health coverage. Is that right?"],
    ["a wrong street number", async (t) => {
      const address = { fieldId: "applicant.home_address", recordId: null };
      t.app.onScreen({ type: "propose", address, raw: ADDRESS });
      await at(t, "applicant.home_address");
      return ["applicant.home_address", null];
    }, ["I have 101 Sample Street, Columbus, Ohio 43004. Is that right?", "I have Sample Street, Columbus, Ohio. Is that right?"], "I have 100 Sample Street, Columbus, OH 43004. Is that right?"],
    ["a name without its spelling", async (t) => {
      t.app.onScreen({ type: "propose", address: { fieldId: "applicant.first_name", recordId: null }, raw: "Surbhi" });
      await at(t, "applicant.first_name");
      return ["applicant.first_name", null];
    }, ["I have Surbhi. Is that right?", "I have Surbhi, spelled S-U-R-B-I. Is that right?"], "I have Surbhi, spelled S-U-R-B-H-I. Is that right?"],
  ];
  it.each(cases)("%s", async (_, prepare, wrong, right) => {
    for (const text of wrong) {
      const t = await talk(family().app);
      const [f, id] = await prepare(t);
      const before = t.app.answer(f, id).confirmed;
      expect(t.c.snapshot().kind, text).toBe("confirm");
      t.speaks({ text });
      t.c.takeRepeat();
      const candidate = t.app.answer(f, id).candidate!;
      await t.says("Yes, that's correct.");
      expect(t.app.answer(f, id), text).toMatchObject({ confirmed: before, candidate: { candidateId: candidate.candidateId } });
      expect(t.now()).toContain(right); // read again, completely
      t.speaks();
      await t.says("Yes, that's correct.");
      expect(t.app.answer(f, id).confirmed?.value).toEqual(candidate.value);
    }
  });
  it("the spoken name of the person is part of the read-back of a date, an amount and a job", async () => {
    const { app, ids } = family();
    const t = await talk(app);
    await t.says("I need to change Daniel's date of birth, it's July 3rd, 1986.");
    await t.calls("correct_answer", { question: `${ids.daniel}/person.date_of_birth`, value: "1986-07-03" });
    expect(t.line()).toBe("I have for Daniel: July 3, 1986. Is that right?");
    t.speaks({ text: "I have for Lucia: July 3, 1986. Is that right?" });
    t.c.takeRepeat();
    await t.says("Yes.");
    expect(app.answer("person.date_of_birth", ids.daniel).candidate).not.toBeNull();
    const u = await talk(family().app);
    await u.says("Change my pay at Sample Bakery to 900 dollars before taxes.");
    await u.calls("correct_answer", { question: `${ids.job1}/employment.gross_pay`, value: "900" });
    expect(u.line()).toBe("I have for Sample Bakery: $900 before taxes. Is that right?");
    u.speaks({ text: "I have for Example Library: $900 before taxes. Is that right?" });
    expect(u.c.takeRepeat()).toBe(true);
  });
});

describe("the right target of a correction, also when only one person has a confirmed answer", () => {
  const build = () => {
    const f = family();
    // A further person without any answers: Daniel, Maria and Lucia are confirmed, Emily is not.
    const emily = f.app.onScreen({ type: "add_record", groupId: "household_member", tag: f.app.view().sections.flatMap((s) => s.groups).find((g) => g.groupId === "household_member")!.addTag! }).recordId!;
    const p = f.app.onScreen({ type: "propose", address: { fieldId: "person.first_name", recordId: emily }, raw: "Emily" });
    f.app.onScreen({ type: "confirm", address: { fieldId: "person.first_name", recordId: emily }, candidateId: p.candidateId! });
    const address = { fieldId: "person.is_married", recordId: emily };
    const m = f.app.onScreen({ type: "propose", address, raw: "yes" });
    f.app.onScreen({ type: "confirm", address, candidateId: m.candidateId! });
    return { ...f, emily };
  };
  it.each([["Change Emily's date of birth to July 3rd, 1986.", "another listed person"], ["Change my sister's date of birth to July 3rd, 1986.", "somebody who is not listed"], ["Change my date of birth to July 3rd, 1986.", "the speaker"], ["Change the date of birth to July 3rd, 1986.", "nobody in particular"]])("%s (%s) never changes Daniel's", async (said) => {
    const { app, ids } = build();
    const t = await talk(app);
    const { revision } = t.c;
    await t.says(said);
    expect(await t.calls("correct_answer", { question: `${ids.daniel}/person.date_of_birth`, value: "1986-07-03" })).toMatchObject({ ok: false, code: "PERSON_UNCLEAR" });
    expect(t.c.revision).toBe(revision);
    expect(t.now()).toMatch(/Ask whose answer should change/);
  });
  it("a job that has no confirmed pay yet is not confused with the one that has", async () => {
    const { app, ids } = family();
    const job = app.onScreen({ type: "add_record", groupId: "employment", parentId: ids.maria }).recordId!;
    const p = app.onScreen({ type: "propose", address: { fieldId: "employment.employer_name", recordId: job }, raw: "Green Garden" });
    app.onScreen({ type: "confirm", address: { fieldId: "employment.employer_name", recordId: job }, candidateId: p.candidateId! });
    const t = await talk(app);
    const { revision } = t.c;
    await t.says("Change my pay at Green Garden to 900 dollars before taxes.");
    expect(await t.calls("correct_answer", { question: `${ids.job1}/employment.gross_pay`, value: "900" })).toMatchObject({ ok: false, code: "PERSON_UNCLEAR" });
    expect(t.c.revision).toBe(revision);
  });
  it("an answer about somebody else is not recorded for the person being asked about", async () => {
    const { app, emily } = build();
    const t = await at(await talk(app), `${emily}/person.date_of_birth`);
    t.speaks();
    await t.says("Daniel's is July 3rd, 1986.");
    expect(await t.calls("propose_answer", { value: "1986-07-03" })).toMatchObject({ ok: false, code: "WRONG_PERSON" });
    expect(app.answer("person.date_of_birth", emily).status).toBe("unanswered");
  });
});

describe("doubtful or unrelated speech", () => {
  it.each(["Hello, who's on the way?", "He is abstract."])("%s at the first question records nothing and the question comes again", async (said) => {
    const t = await talk();
    t.speaks();
    await t.says(said);
    for (const value of ["contact_person", "authorized_representative", "helper"]) expect(await t.calls("propose_answer", { value })).toMatchObject({ ok: false, code: "CHOICE_UNCLEAR" });
    expect(t.c.revision).toBe(0);
  });
  it.each(["Hello, who's on the way?", "He is abstract."])("%s during a read-back is not a yes", async (said) => {
    const t = await talk();
    await t.plain("I'm helping someone.");
    const p = await t.calls("propose_answer", { value: "helper" });
    t.speaks();
    await t.says(said);
    expect(await t.calls("confirm_answer", { candidate_id: p.output.candidate_id })).toMatchObject({ ok: false });
    expect(t.app.answer("parties.respondent_role").confirmed).toBeNull();
  });
  it("a question is not a free-text answer", async () => {
    const t = await at(await talk(), "applicant.suffix");
    t.speaks();
    await t.says("Hello, who's on the way?");
    expect(await t.calls("propose_answer", { value: "on the way" })).toMatchObject({ ok: false, code: "NOT_WHAT_WAS_SAID" });
  });
  it("low confidence: no answer, skip, correction, change of person or finished list, and not even a no", async () => {
    const { app, ids } = family();
    const t = await talk(app);
    const { revision } = t.c;
    const focus = t.c.snapshot().key;
    const attempts: [string, Record<string, number>, string, object][] = [
      ["I want to go on with Lucia please.", { Lucia: 0.1 }, "select_record", { person: "Lucia" }],
      ["Please skip that one for now okay.", { skip: 0.1 }, "defer_question", { as: "later" }],
      ["Change Lucia's date of birth to November 21st, 2016.", { "21st": 0.1 }, "correct_answer", { question: `${ids.lucia}/person.date_of_birth`, value: "2016-11-21" }],
    ];
    for (const [said, low, tool, args] of attempts) {
      t.speaks();
      await t.says(said, low);
      expect(await t.calls(tool, args), said).toMatchObject({ ok: false, code: "TRANSCRIPT_UNCERTAIN" });
      expect([t.c.revision, t.c.snapshot().key], said).toEqual([revision, focus]);
      expect(t.now()).toMatch(/didn't catch that clearly/);
    }
    const u = await talk();
    await u.plain("I'm helping someone.");
    await u.calls("propose_answer", { value: "helper" });
    u.speaks();
    await u.says("No.", { No: 0.05 });
    expect(u.app.answer("parties.respondent_role").candidate?.value).toBe("helper");
    expect(u.now()).toContain("I have Someone helping. Is that right?");
  });
  it("a doubtful date, amount or yes is asked again; a clear value in a longer doubtful sentence still counts", async () => {
    const t = await talk();
    await t.tell("I'm the contact person.", "contact_person");
    t.speaks();
    await t.says("Well yes I think we do.", { yes: 0.1 });
    await t.calls("propose_answer", { value: "yes" });
    expect(t.app.answer("parties.contact_is_person_1").status).toBe("unanswered");
    await at(t, "applicant.first_name");
    t.speaks();
    await t.says("Hi there. My first name is Maria.", { there: 0.1 });
    expect(await t.calls("propose_answer", { value: "Maria" })).toMatchObject({ ok: true });
  });
  it("a doubtful word that carries no answer does not spoil a clear address; a doubtful number does", async () => {
    for (const [low, ok] of [[{ "It's": 0.05 }, true], [{ "43004": 0.05 }, false], [{ "100": 0.05 }, false], [{ Sample: 0.05 }, false]] as [Record<string, number>, boolean][]) {
      const t = await at(await talk(), "applicant.home_address");
      t.speaks();
      await t.says("It's 100 Sample Street, Columbus, Ohio, 43004.", low);
      expect((await t.calls("propose_answer", { value: ADDRESS })).ok, JSON.stringify(low)).toBe(ok);
    }
  });
  it("when the answer is clear, the reply that records it is silent", async () => {
    const { ApplicationBackend } = await import("@/integrations/realtime/application-backend");
    const t = await talk();
    t.speaks();
    const b = new ApplicationBackend({ conversation: t.c, onAccessEnded: () => undefined, record: () => undefined });
    const { turn } = await import("./fixtures");
    const plan = await b.planResponse("turn", [turn("I'm helping someone.", 1)]);
    expect(plan).toMatchObject({ forced: true, response: { output_modalities: ["text"], tool_choice: { name: "propose_answer" } } });
  });
  it("a correction that was not understood after the last question is asked for again, not passed over", async () => {
    const { app, ids } = family();
    const t = await talk(app);
    for (let i = 0; i < 120 && t.c.step.kind !== "done"; i++) {
      const s = t.c.step;
      app.onScreen("field" in s ? { type: "set_aside", address: s.field.address, as: "deferred" } : { type: "set_collection", groupId: s.group.groupId, status: "deferred" });
      await t.c.refresh();
    }
    await t.says("Change Lucia's date of birth to November 21st, 2016.", { "21st": 0.1 });
    await t.calls("correct_answer", { question: `${ids.lucia}/person.date_of_birth`, value: "2016-11-21" });
    expect(t.line()).toBe("Sorry, I didn't catch that clearly. Could you say that again?");
  });
  it("a correction split by a pause is one correction (live evaluation); an older sentence is not added to it", async () => {
    const { app, ids } = family();
    const t = await talk(app);
    t.speaks();
    await t.says("I need to change my pay at Sample Bakery.");
    await t.says("It's 900 dollars before taxes."); // the reply to the first half was cancelled
    expect(t.reply.toolChoice).toEqual({ type: "function", name: "correct_answer" });
    expect(await t.calls("correct_answer", { question: `${ids.job1}/employment.gross_pay`, value: "900" })).toMatchObject({ ok: true });
    expect(app.answer("employment.gross_pay", ids.job1).candidate?.value).toMatchObject({ cents: 90000 });
    const u = await talk(family().app);
    u.speaks();
    await u.says("I need to change my pay at Sample Bakery.");
    u.speaks({ text: "What is the new amount?" }); // heard to the end
    await u.says("It's 900 dollars before taxes.");
    expect(await u.calls("correct_answer", { question: `${ids.job1}/employment.gross_pay`, value: "900" })).toMatchObject({ ok: false, code: "PERSON_UNCLEAR" });
  });
});

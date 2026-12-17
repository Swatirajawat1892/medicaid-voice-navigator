import { describe, expect, it } from "vitest";
import { CONTEXT_MODES } from "@/core/voice/selection";
import { syntheticHousehold } from "@forms/ohio-medicaid/2025-11/synthetic-application";
import { memoryApplication, talk } from "./talk";

/**
 * TASK-REL-001. Which confirmed answer is changed is decided by what the user said. The model's reference is never enough, neither
 * for the field nor for the record, whether its call is well formed or not. SYNTHETIC data, the model is scripted.
 */
type App = ReturnType<typeof memoryApplication>;
const family = () => { const { scenario, ids } = syntheticHousehold(); return { app: memoryApplication(scenario.state), ids }; };
const PAY = "employment.gross_pay";
const set = (app: App, recordId: string | null, fieldId: string, raw: unknown) => { const address = { fieldId, recordId }; app.onScreen({ type: "confirm", address, candidateId: app.onScreen({ type: "propose", address, raw }).candidateId! }); };
/** Nothing waits for a yes, and nothing was opened for a change. */
const untouched = (app: App, revision: number) => { expect(app.view().revision).toBe(revision); expect(app.view().sections.flatMap((s) => [...s.fields, ...s.groups.flatMap((g) => g.records.flatMap((r) => r.fields))]).filter((f) => f.pending).map((f) => f.key)).toEqual([]); };

describe.each(CONTEXT_MODES)("answers of the same person, context: %s", (context) => {
  const FIELDS: [said: string, value: unknown, keys: (i: ReturnType<typeof family>["ids"]) => string[]][] = [
    ["Change my name to Marie.", "Marie", (i) => ["applicant.first_name", "applicant.last_name", `${i.maria}/person.first_name`, `${i.maria}/person.last_name`]],
    ["Change my last name to Sample.", "Sample", (i) => ["applicant.last_name", `${i.maria}/person.last_name`]],
    ["I want to change Daniel's name to David.", "David", (i) => [`${i.daniel}/person.first_name`, `${i.daniel}/person.last_name`]],
    ["I need to change something about Daniel.", "1986-07-03", (i) => [`${i.daniel}/person.date_of_birth`, `${i.daniel}/person.sex`]],
    ["Please change my job at Sample Bakery.", "900", (i) => [`${i.job1}/${PAY}`, `${i.job1}/employment.employer_name`, `${i.job1}/employment.pay_frequency`]],
  ];
  it.each(FIELDS)("%s fits several: no reference of the model decides", async (said, value, keys) => {
    for (const malformed of [false, true]) {
      const { ids } = family();
      for (const question of keys(ids)) {
        const { app } = family(), t = await talk(app, undefined, { context }), before = t.c.snapshot().key, { revision } = t.c;
        t.speaks();
        await t.says(said);
        const r = await t.calls("correct_answer", malformed ? { question, value, extra: 1 } : { question, value });
        expect(r, question).toMatchObject({ ok: false, code: malformed ? "INVALID_ARGUMENTS" : "TARGET_UNCLEAR" });
        untouched(app, revision);
        expect(t.c.snapshot().key, question).toBe(before);
        expect(t.now(), question).toMatch(/Ask which/);
      }
    }
  });
  it("the question is the same whatever the model named, and the user's answer decides", async () => {
    const asked = new Set<string>();
    for (const named of ["first_name", "last_name"]) {
      const { app, ids } = family(), t = await talk(app, undefined, { context });
      t.speaks();
      await t.says("Change Daniel's name.");
      await t.calls("correct_answer", { question: `${ids.daniel}/person.${named}`, value: "David" });
      asked.add(t.now());
      expect(t.now()).toMatch(/first name.*last name/s);
      t.speaks({ text: "Which one is meant, his first name or his last name?" });
      await t.says("The last name.");
      expect(t.reply.toolChoice).toEqual({ type: "function", name: "correct_answer" });
      // The wrong one again: what the user said wins, and the conversation goes to it.
      expect((await t.calls("correct_answer", { question: `${ids.daniel}/person.first_name`, value: "David" })).ok).toBe(false);
      expect(t.c.snapshot().key).toBe(`${ids.daniel}/person.last_name`);
    }
    expect(asked.size).toBe(1);
  });
  it("another answer than the one the words mean is refused, and the right one is asked for", async () => {
    const { app, ids } = family(), t = await talk(app, undefined, { context }), { revision } = t.c;
    t.speaks();
    await t.says("Change my pay at Sample Bakery to 900 dollars before taxes.");
    expect(await t.calls("correct_answer", { question: `${ids.job1}/employment.employer_name`, value: "900 dollars" })).toMatchObject({ ok: false, code: "TARGET_UNCLEAR" });
    untouched(app, revision);
    expect(t.c.snapshot().key).toBe(`${ids.job1}/${PAY}`);
  });
  it("the same name at two places of the form: the place or the position decides", async () => {
    for (const [reply, key] of [["The second one.", (i: string) => `${i}/person.last_name`], ["The first one.", () => "applicant.last_name"]] as const) {
      const { app, ids } = family(), t = await talk(app, undefined, { context });
      t.speaks();
      await t.says("Change my last name to Sample.");
      await t.calls("correct_answer", { question: "applicant.last_name", value: "Sample" });
      t.speaks({ text: "Which one is meant?" });
      await t.says(reply);
      await t.calls("correct_answer", { question: "x" });
      expect(t.c.snapshot().key, reply).toBe(key(ids.maria));
    }
  });
});

describe("records that fit equally", () => {
  /** Two jobs at the same employer. */
  function twins() {
    const { app, ids } = family(), twin = app.onScreen({ type: "add_record", groupId: "employment", parentId: ids.maria }).recordId!;
    set(app, twin, "employment.employer_name", "Sample Bakery");
    set(app, twin, PAY, { amount: "400", basis: "gross" });
    return { app, ids, twin };
  }
  it("two jobs at the same employer: neither is chosen, they are told apart by number, and the read-back says which", async () => {
    for (const second of [true, false]) {
      const { app, ids, twin } = twins(), target = second ? twin : ids.job1, other = second ? ids.job1 : twin;
      for (const named of [ids.job1, twin]) {
        const t = await talk(app), { revision } = t.c;
        t.speaks();
        await t.says("Change my pay at Sample Bakery to 900 dollars before taxes.");
        expect(await t.calls("correct_answer", { question: `${named}/${PAY}`, value: "900" })).toMatchObject({ ok: false });
        untouched(app, revision);
      }
      const number = (id: string) => app.view().sections.flatMap((s) => s.groups).flatMap((g) => g.records).find((r) => r.recordId === id)!.number;
      const t = await talk(app);
      t.speaks();
      await t.says("Change my pay at Sample Bakery.");
      await t.calls("correct_answer", { question: `${other}/${PAY}`, value: "900" });
      expect(t.now()).toContain(`Sample Bakery number ${number(ids.job1)}`);
      expect(t.now()).toContain(`Sample Bakery number ${number(twin)}`);
      t.speaks({ text: "Which one is meant?" });
      await t.says(`Number ${number(target)}.`);
      expect((await t.calls("correct_answer", { question: `${other}/${PAY}`, value: "900" })).ok).toBe(false);
      t.speaks({ text: "Which one is meant?" });
      await t.says(`Number ${number(target)}.`);
      expect(await t.calls("correct_answer", { question: `${target}/${PAY}`, value: "900" })).toMatchObject({ ok: true });
      expect(t.c.snapshot().key).toBe(`${target}/${PAY}`);
      t.speaks();
      await t.says("900 dollars before taxes.");
      await t.calls("propose_answer", { value: "900" });
      expect(t.line()).toBe(`I have for Sample Bakery number ${number(target)}: $900 before taxes. Is that right?`);
      t.speaks();
      await t.says("Yes.");
      expect(app.answer(PAY, target).confirmed?.value).toMatchObject({ cents: 90000 });
      expect(app.answer(PAY, other).confirmed?.value).not.toMatchObject({ cents: 90000 });
    }
  });
  it("two people with that answer, and a malformed call that names one of them", async () => {
    for (const who of ["maria", "daniel", "lucia"] as const) {
      const { app, ids } = family(), t = await talk(app), { revision } = t.c, before = t.c.snapshot().key;
      t.speaks();
      await t.says("Change the birthday.");
      await t.calls("correct_answer", { question: `${ids[who]}/person.date_of_birth`, value: null });
      untouched(app, revision);
      expect(t.c.snapshot().key).toBe(before);
      expect(t.now()).toMatch(/whose/i);
    }
  });
});

describe("an answer is not chosen because the others are unclear", () => {
  it("\"change the pay\" without a name: not the only one whose question is asked once", async () => {
    const { ids } = family();
    for (const question of [`${ids.job1}/${PAY}`, `${ids.job2}/${PAY}`, ...family().app.view().sections.flatMap((s) => s.groups).filter((g) => g.groupId === "self_employment").flatMap((g) => g.records).map((r) => `${r.recordId}/self_employment.gross_income`)]) for (const extra of [{}, { wrong: 1 }]) {
      const { app } = family(), t = await talk(app), { revision } = t.c, before = t.c.snapshot().key;
      t.speaks();
      await t.says("Change the pay to 900 dollars before taxes.");
      expect((await t.calls("correct_answer", { question, value: "900", ...extra })).ok, question).toBe(false);
      untouched(app, revision);
      expect(t.c.snapshot().key).toBe(before);
    }
  });
});

describe("clear requests are not asked about", () => {
  it.each<[string, unknown, (i: ReturnType<typeof family>["ids"]) => string]>([
    ["Change Lucia's birthday to November 21st, 2016.", "2016-11-21", (i) => `${i.lucia}/person.date_of_birth`],
    ["Change Daniel to July 3rd, 1986.", "1986-07-03", (i) => `${i.daniel}/person.date_of_birth`],
    ["Change my phone number to 614 555 0142.", "6145550142", () => "applicant.phone"],
    ["Change my zip code to 43005.", { zip: "43005" }, () => "applicant.home_address"],
    ["I need to change my address.", { city: "Columbus" }, () => "applicant.home_address"],
    ["Change my salary at Sample Bakery to 900 dollars before taxes.", "900", (i) => `${i.job1}/${PAY}`],
    ["Change how often I'm paid at Sample Bakery to every week.", "weekly", (i) => `${i.job1}/employment.pay_frequency`],
    ["Change my employer Sample Bakery to Green Garden.", "Green Garden", (i) => `${i.job1}/employment.employer_name`],
    ["Change Daniel's last name to Sample.", "Sample", (i) => `${i.daniel}/person.last_name`],
    ["Change Lucia's health coverage to no.", "no", (i) => `${i.lucia}/person.wants_health_coverage`],
    ["Please correct that Lucia is my stepdaughter.", "stepdaughter", (i) => `${i.lucia}/person.relationship_to_person_1`],
  ])("%s", async (said, value, key) => {
    const { app, ids } = family(), t = await talk(app);
    t.speaks();
    await t.says(said);
    expect(await t.calls("correct_answer", { question: key(ids), value })).toMatchObject({ ok: true });
    expect(t.c.snapshot().key).toBe(key(ids));
  });
  it("\"change it\" while that answer is being asked for means that answer", async () => {
    const { app, ids } = family(), t = await talk(app), pay = `${ids.job1}/${PAY}`;
    t.speaks();
    await t.says("Change my pay at Sample Bakery.");
    await t.calls("correct_answer", { question: "x" });
    expect(t.c.snapshot().key).toBe(pay);
    t.speaks();
    await t.says("Change it to 900 dollars before taxes.");
    expect((await t.calls(typeof t.reply.toolChoice === "object" ? t.reply.toolChoice.name : "propose_answer", typeof t.reply.toolChoice === "object" && t.reply.toolChoice.name === "correct_answer" ? { question: pay, value: "900" } : { value: "900" })).ok).toBe(true);
    expect(app.answer(PAY, ids.job1).candidate?.value).toMatchObject({ cents: 90000 });
  });
});

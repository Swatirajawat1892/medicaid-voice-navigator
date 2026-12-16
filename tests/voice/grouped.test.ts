import { describe, expect, it } from "vitest";
import { projectApplication } from "@/core/application/view";
import { ruleReferences } from "@/core/form-engine";
import { type ConfirmationPlan, MAX_BATCH, policyOf } from "@/core/voice/policy";
import { buildGroupReadBack, saysBack } from "@/core/voice/read-back";
import { indexView } from "@/core/voice/steps";
import { ohioMedicaidForm, ohioMedicaidRegistry as reg } from "@forms/ohio-medicaid/2025-11";
import { confirmationPlan } from "@forms/ohio-medicaid/2025-11/confirmation";
import { syntheticHousehold } from "@forms/ohio-medicaid/2025-11/synthetic-application";
import { memoryApplication, talk } from "./talk";
import { goTo } from "./walk";

/** TASK-003D.2. A few related answers are read back together. Nothing is confirmed without a yes to all of it. SYNTHETIC data. */
const PAY = "employment.gross_pay", OFTEN = "employment.pay_frequency";
/** Maria's new job, with its employer confirmed. */
async function newJob(plan: ConfirmationPlan | undefined = confirmationPlan) {
  const { scenario, ids } = syntheticHousehold();
  const app = memoryApplication(scenario.state);
  const job = app.onScreen({ type: "add_record", groupId: "employment", parentId: ids.maria }).recordId!;
  const address = { fieldId: "employment.employer_name", recordId: job };
  const p = app.onScreen({ type: "propose", address, raw: "Green Garden" });
  app.onScreen({ type: "confirm", address, candidateId: p.candidateId! });
  const t = await goTo(await talk(app, plan), `${job}/${PAY}`);
  return { app, job, ids, t };
}
async function payAndFrequency() {
  const x = await newJob();
  const { t } = x;
  t.speaks();
  await t.says("900 dollars before taxes.");
  await t.calls("propose_answer", { value: "900" });
  expect(t.now()).toMatch(/How often are you paid\?/); // not read back yet
  t.speaks();
  await t.says("Every two weeks.");
  await t.calls("propose_answer", { value: "biweekly" });
  return x;
}
const SENTENCE = "I have for Green Garden: pay of $900 before taxes; and paid biweekly. Is that right?";

describe("pay: amount, basis and frequency", () => {
  it("one read-back with the job, one yes, two confirmed answers", async () => {
    const { app, job, t } = await payAndFrequency();
    expect(t.now()).toContain(SENTENCE);
    expect([app.answer(PAY, job).confirmed, app.answer(OFTEN, job).confirmed]).toEqual([null, null]);
    expect(t.c.snapshot().group).toEqual([`${job}/${PAY}`, `${job}/${OFTEN}`]);
    t.speaks({ text: `Thank you. ${SENTENCE}` });
    await t.says("Yes, that's right.");
    expect([app.answer(PAY, job).confirmed?.value, app.answer(OFTEN, job).confirmed?.value]).toEqual([{ cents: 90000, basis: "gross" }, "biweekly"].map((v) => (typeof v === "object" ? expect.objectContaining(v) : v)));
  });
  it.each([
    ["one item left out", "I have for Green Garden: pay of $900 before taxes. Is that right?"], ["another amount", "I have for Green Garden: pay of $800 before taxes; and paid biweekly. Is that right?"], ["another frequency", "I have for Green Garden: pay of $900 before taxes; and paid weekly. Is that right?"],
    ["no tax basis", "I have for Green Garden: pay of $900; and paid biweekly. Is that right?"], ["another job", "I have for Sample Bakery: pay of $900 before taxes; and paid biweekly. Is that right?"], ["only the question", "Is that right?"],
  ])("%s: the yes confirms nothing", async (_, text) => {
    const { app, job, t } = await payAndFrequency();
    t.speaks({ text });
    await t.says("Yes.");
    expect([app.answer(PAY, job).confirmed, app.answer(OFTEN, job).confirmed]).toEqual([null, null]);
    expect(t.now()).toContain(SENTENCE);
  });
  it("the yes belongs to exactly these candidates: a change on screen of one of them needs a new read-back", async () => {
    const { app, job, t } = await payAndFrequency();
    t.speaks();
    app.onScreen({ type: "propose", address: { fieldId: PAY, recordId: job }, raw: { amount: "950", basis: "gross" } });
    await t.says("Yes.");
    expect([app.answer(PAY, job).confirmed, app.answer(OFTEN, job).confirmed]).toEqual([null, null]);
    expect(t.now()).toContain("pay of $950 before taxes; and paid biweekly");
  });
  it.each([["No, it's every week.", OFTEN, "weekly", "pay of $900 before taxes; and paid weekly"], ["No, the amount is 950 dollars before taxes.", PAY, "950", "pay of $950 before taxes; and paid biweekly"]] as const)("%s changes one; the other stays a candidate, and both are read again", async (said, field, value, sentence) => {
    const { app, job, t } = await payAndFrequency();
    t.speaks();
    await t.says(said);
    expect(t.reply.toolChoice).toEqual({ type: "function", name: "propose_answer" });
    expect(await t.calls("propose_answer", { value })).toMatchObject({ ok: true });
    const other = field === PAY ? OFTEN : PAY;
    expect([app.answer(field, job).confirmed, app.answer(other, job).confirmed, app.answer(other, job).candidate === null]).toEqual([null, null, false]);
    expect(t.now()).toContain(sentence);
    t.speaks();
    await t.says("Yes.");
    expect(app.answer(OFTEN, job).confirmed).not.toBeNull();
  });
  it("a plain no asks which one; naming it asks only that one", async () => {
    const { app, job, t } = await payAndFrequency();
    t.speaks();
    await t.says("No.");
    expect(t.line()).toBe("Sorry about that. Which one is wrong: the pay or how often?");
    t.speaks();
    await t.says("The amount.");
    expect(t.now()).toContain("How much do you earn per pay period, before taxes?");
    expect(app.answer(OFTEN, job).candidate?.value).toBe("biweekly");
    t.speaks();
    await t.says("950 dollars before taxes.");
    await t.calls("propose_answer", { value: "950" });
    expect(t.now()).toContain("pay of $950 before taxes; and paid biweekly");
  });
  it("a misheard reply does not spoil the group either", async () => {
    const { app, job, t } = await payAndFrequency();
    t.speaks();
    await t.says("He started.");
    expect(t.now()).toContain(SENTENCE);
    t.speaks();
    await t.says("Yes.");
    expect(app.answer(PAY, job).confirmed).not.toBeNull();
  });
  it("a doubtful amount is confirmed on its own first", async () => {
    const { t } = await newJob();
    t.speaks();
    await t.says("It is 900 dollars before taxes um hmm.", { hmm: 0.1 });
    await t.calls("propose_answer", { value: "900" });
    const alone = t.c.step.kind === "confirm" && !("items" in t.c.step && t.c.step.items);
    expect(alone || t.app.s.commands.at(-1)!.type !== "propose").toBe(true);
  });
  it("if saving stops halfway, only what was saved is called confirmed", async () => {
    const { app, job, t } = await payAndFrequency();
    t.speaks();
    const execute = app.port.execute;
    let n = 0;
    app.port.execute = (c, o) => { if (c.type === "confirm" && ++n === 2) app.s.fail = "before"; return execute(c, o); };
    await t.says("Yes.");
    expect([app.answer(PAY, job).confirmed !== null, app.answer(OFTEN, job).confirmed]).toEqual([true, null]);
    expect(t.reply.instructions).toMatch(/CONFIRMED and saved: \$900 before taxes\./);
    expect(t.now()).toMatch(/could NOT be saved/);
  });
  it("another person is not reached before the group is confirmed", async () => {
    const { app, job, t } = await payAndFrequency();
    t.speaks();
    await t.says("Can we go on with Lucia?");
    await t.calls("select_record", { person: "Lucia" });
    expect(t.now()).toContain(SENTENCE);
    t.speaks();
    await t.says("Yes.");
    expect(app.answer(PAY, job).confirmed).not.toBeNull();
  });
  it("the follow-up of \"Other\" comes only after the group is confirmed", async () => {
    const { app, job, t } = await newJob();
    t.speaks();
    await t.says("900 dollars before taxes.");
    await t.calls("propose_answer", { value: "900" });
    t.speaks();
    await t.says("Other.");
    await t.calls("propose_answer", { value: "other" });
    expect(t.c.step.kind).toBe("confirm");
    t.speaks();
    await t.says("Yes.");
    expect(app.answer(OFTEN, job).confirmed?.value).toBe("other");
    expect(t.c.snapshot().key).toBe(`${job}/employment.pay_frequency_other`);
  });
});

describe("a name", () => {
  it("first and last name are read back together, both spelled; a later call continues the same way", async () => {
    const app = memoryApplication();
    const t = await talk(app, confirmationPlan);
    await t.tell("I'm helping someone.", "helper");
    await t.plain("No."); await t.plain("Yes.");
    await t.plain("No."); await t.plain("Yes.");
    t.speaks();
    await t.says("Emily.");
    await t.calls("propose_answer", { value: "Emily" });
    expect(t.line()).toContain("What is Emily's middle name, if any?");
    t.speaks();
    await t.says("She doesn't have one.");
    const later = await talk(app, confirmationPlan); // the call ended here
    expect(later.now()).toContain("What is Emily's last name?");
    later.speaks();
    await later.says("Example.");
    await later.calls("propose_answer", { value: "Example" });
    expect(later.now()).toContain("I have: first name Emily, spelled E-M-I-L-Y; and last name Example, spelled E-X-A-M-P-L-E. Is that right?");
    later.speaks({ text: "I have: first name Emily; and last name Example. Is that right?" });
    await later.says("Yes.");
    expect(app.answer("applicant.first_name").confirmed).toBeNull(); // the spelling was left out
    later.speaks();
    await later.says("No, the last name is Sample.");
    await later.calls("propose_answer", { value: "Sample" });
    later.speaks();
    await later.says("Yes.");
    expect([app.answer("applicant.first_name").confirmed?.value, app.answer("applicant.last_name").confirmed?.value]).toEqual(["Emily", "Sample"]);
  });
});

describe("policies", () => {
  it("only groups of two or three answers of one person or entry, which open no other question", () => {
    const branching = new Set<string>();
    for (const f of ohioMedicaidForm.fields) ruleReferences(f.applicability).fields.forEach((x) => branching.add(x));
    for (const b of confirmationPlan.batches) {
      expect(b.items.length).toBeGreaterThanOrEqual(2);
      expect(b.items.length).toBeLessThanOrEqual(MAX_BATCH);
      const defs = b.items.map((i) => reg.field(i.field)!);
      expect(new Set(defs.map((d) => JSON.stringify(d.scope))).size, b.id).toBe(1);
      expect(defs.every((d) => ["person_name", "money", "enum"].includes(d.dataType)), b.id).toBe(true);
      // Only the last one may have a follow-up question.
      expect(defs.slice(0, -1).filter((d) => branching.has(d.id)).map((d) => d.id), b.id).toEqual([]);
    }
    for (const id of ["person.date_of_birth", "applicant.phone", "applicant.home_address", "person.wants_health_coverage", "person.is_us_citizen_or_national", "person.relationship_to_person_1", "parties.respondent_role"]) expect(policyOf(confirmationPlan, id), id).toBe("explicit_immediate");
  });
  it("confirm_on_review waits for the end, and is still confirmed only by a yes; manual_only is never asked", async () => {
    const plan: ConfirmationPlan = { batches: [], policies: { "parties.respondent_role": "confirm_on_review", "applicant.middle_name": "manual_only" } };
    const t = await talk(memoryApplication(), plan);
    t.speaks();
    await t.says("I'm the contact person.");
    await t.calls("propose_answer", { value: "contact_person" });
    const asked = new Set<string>();
    for (let i = 0; i < 80 && t.c.step.kind !== "confirm"; i++) {
      const s = t.c.step;
      if (s.kind === "done") break;
      if ("field" in s) asked.add(s.field.key);
      t.app.onScreen("field" in s ? { type: "set_aside", address: s.field.address, as: "deferred" } : { type: "set_collection", groupId: s.group.groupId, status: "deferred" });
      await t.c.refresh();
    }
    expect(asked.size).toBeGreaterThan(5);
    expect(asked.has("applicant.middle_name")).toBe(false);
    expect(t.app.answer("parties.respondent_role")).toMatchObject({ confirmed: null, candidate: { value: "contact_person" } });
    await t.repeats();
    t.speaks();
    await t.says("Yes.");
    expect(t.app.answer("parties.respondent_role").confirmed?.value).toBe("contact_person");
  });
  it("every group sentence is recognized, also with a word of thanks, and no sentence of another value", () => {
    const ix = indexView(projectApplication(reg, syntheticHousehold().scenario.state));
    const people = ix.people.map((p) => p.label);
    const f = [...ix.fields.values()];
    const items = (pay: string, often: string) => [{ field: f.find((x) => x.address.fieldId === PAY)!, display: pay, label: "pay of" }, { field: f.find((x) => x.address.fieldId === OFTEN)!, display: often, label: "paid" }];
    const a = buildGroupReadBack(items("$900.00 gross", "Biweekly"), people, "Daniel", []), b = buildGroupReadBack(items("$900.00 gross", "Weekly"), people, "Daniel", []), c = buildGroupReadBack(items("$900.00 gross", "Biweekly"), people, "Lucia", []);
    expect([saysBack(a.sentence, a), saysBack(`Thank you. ${a.sentence}`, a), saysBack(a.sentence.replace("$900", "nine hundred dollars"), a)]).toEqual([true, true, false]);
    expect([saysBack(b.sentence, a), saysBack(c.sentence, a), saysBack(a.sentence, c)]).toEqual([false, false, false]);
  });
});

describe("how often the user is asked to confirm", () => {
  /** The same scripted user, the same answers: a contact's name and a job with pay. */
  async function section(plan?: ConfirmationPlan) {
    const t = await talk(memoryApplication(), plan);
    const SAY: Record<string, [string, unknown]> = { "parties.respondent_role": ["I'm helping someone.", "helper"], "applicant.first_name": ["Emily.", "Emily"], "applicant.last_name": ["Example.", "Example"], "person.first_name": ["Robert.", "Robert"], "person.last_name": ["Sample.", "Sample"], "person.date_of_birth": ["March 14th, 1988.", "1988-03-14"], "person.sex": ["Male.", "male"], "applicant.phone": ["614 555 0100.", "6145550100"], "applicant.home_address": ["100 Sample Street, Columbus, Ohio 43004.", { line1: "100 Sample Street", city: "Columbus", state: "OH", zip: "43004" }], "application.health_programs": ["Medicaid for families.", ["families"]], "income.employment_statuses": ["Employed.", ["employed"]], "employment.employer_name": ["Green Garden.", "Green Garden"], "employment.gross_pay": ["900 dollars before taxes.", "900"], "employment.pay_frequency": ["Every two weeks.", "biweekly"] };
    let confirmations = 0, questions = 0;
    for (let i = 0; i < 200 && t.c.snapshot().listId !== "employment" || (t.c.step.kind !== "more" && i < 200); i++) {
      const s = t.c.step;
      if (s.kind === "done") break;
      t.speaks();
      if (s.kind === "confirm") { confirmations++; await t.says("Yes."); continue; }
      questions++;
      if (s.kind === "add") { await t.says(s.group.isPeople ? "Robert." : "Yes."); if (s.group.isPeople) await t.calls("add_record", { list: s.group.groupId, name: "Robert" }); continue; }
      if (s.kind === "more") { await t.says("No."); continue; }
      const a = "field" in s ? SAY[s.field.address.fieldId] : undefined;
      if (a) { await t.says(a[0]); await t.calls("propose_answer", { value: a[1] }); } else if ("field" in s && s.field.dataType === "boolean") await t.says("No."); else await t.says("Skip that for now.");
    }
    const confirmed = Object.values(t.app.s.state.answers).filter((x) => x.confirmed).length;
    return { confirmations, questions, turns: t.turns.length, confirmed, values: JSON.stringify(Object.entries(t.app.s.state.answers).map(([k, x]) => [k, x.confirmed?.value ?? null]).sort()) };
  }
  it("grouping saves confirmations and turns, and the saved answers are the same", async () => {
    const one = await section(), grouped = await section(confirmationPlan);
    console.info(`confirmations ${one.confirmations} -> ${grouped.confirmations}; questions ${one.questions} -> ${grouped.questions}; turns ${one.turns} -> ${grouped.turns}; per 20 questions ${(one.confirmations / one.questions * 20).toFixed(1)} -> ${(grouped.confirmations / grouped.questions * 20).toFixed(1)}`);
    expect(grouped.values).toBe(one.values);
    expect(grouped.confirmed).toBe(one.confirmed);
    expect(grouped.questions).toBe(one.questions);
    expect(grouped.confirmations).toBeLessThan(one.confirmations);
    expect(grouped.turns).toBeLessThan(one.turns);
  }, 20_000);
});

import { describe, expect, it } from "vitest";
import { calculateProgress, confirmAnswer, type FieldAddress, type FormState, getAnswer, planQuestions, projectReview, questionText, removeRecord, setCollection } from "@/core/form-engine";
import { ohioMedicaidRegistry as reg } from "@forms/ohio-medicaid/2025-11";
import { scenario, syntheticHousehold, SYNTHETIC_AS_OF } from "@forms/ohio-medicaid/2025-11/synthetic-application";

/**
 * The seven failures that independent testing reproduced on TASK-003A (commit
 * 40be078), one test each. SYNTHETIC data.
 *
 * Only functions that already existed in 40be078 are used, so a failure there
 * is the defect and not a missing function. The one signature that changed is
 * isolated in `remove`. Plain `expect` lines are controls that hold on both
 * versions; `expect.soft` lines are the required behavior and list every
 * violation. How to run this against 40be078: docs/PROGRESS.md.
 */
const remove = (state: FormState, recordId: string) => removeRecord(reg, state, recordId);

const HOUSEHOLD = "household_member";
const at = (fieldId: string, recordId: string | null = null): FieldAddress => ({ fieldId, recordId });
const same = (a: FieldAddress, b: FieldAddress) => a.fieldId === b.fieldId && a.recordId === b.recordId;
const removed = (state: FormState, recordId: string): FormState => {
  const r = remove(state, recordId);
  if (!r.ok) throw new Error(r.code);
  return r.state;
};
/** The value the review screen presents as a current confirmed answer. */
const shownAsConfirmed = (state: FormState, a: FieldAddress) => projectReview(reg, state).sections.flatMap((s) => s.entries).find((e) => same(e.address, a))!.confirmed;
/** Whether the engine still wants something from the person about this answer. */
const asksAbout = (state: FormState, a: FieldAddress) => planQuestions(reg, state).some((i) => "address" in i && same(i.address, a));
const openLists = (state: FormState) => calculateProgress(reg, state).sections.flatMap((s) => s.openLists);
const confirmedCount = (state: FormState, section: string) => calculateProgress(reg, state).sections.find((s) => s.sectionId === section)!.confirmed;

/** Lucia, who wants coverage, is the person a coverage record refers to. */
function coverage() {
  const { scenario: s, ids } = syntheticHousehold();
  s.set("coverage.anyone_enrolled", true);
  const record = s.add("current_coverage");
  s.set("current_coverage.type", "medicaid", record);
  return { s, ids, covered: at("current_coverage.covered_people", record) };
}

describe("TASK-003A independent test failures", () => {
  it("1. a household without an active Person 1 cannot be completed", () => {
    const s = scenario(reg);
    s.add(HOUSEHOLD, { tag: "additional" });
    expect.soft(setCollection(reg, s.state, HOUSEHOLD, "complete").ok).toBe(false);
    s.add(HOUSEHOLD, { tag: "person_1" });
    expect(setCollection(reg, s.state, HOUSEHOLD, "complete").ok).toBe(true);
  });

  it("2. removing Person 1 reopens a completed household until there is a replacement", () => {
    const { scenario: s, ids } = syntheticHousehold();
    expect(openLists(s.state)).not.toContain(HOUSEHOLD);
    const after = removed(s.state, ids.maria);
    expect.soft(after.collections[HOUSEHOLD]).not.toBe("complete");
    expect.soft(openLists(after)).toContain(HOUSEHOLD);
    expect.soft(planQuestions(reg, after).some((i) => i.kind === "add_record" && i.groupId === HOUSEHOLD)).toBe(true);
    expect.soft(setCollection(reg, after, HOUSEHOLD, "complete").ok).toBe(false);
    const again = scenario(reg, after);
    again.add(HOUSEHOLD, { tag: "person_1" });
    expect(setCollection(reg, again.state, HOUSEHOLD, "complete").ok).toBe(true);
  });

  it("3. a confirmed coverage answer that names a removed person is kept, but flagged and no longer current", () => {
    const { s, ids, covered } = coverage();
    s.set(covered.fieldId, [ids.lucia], covered.recordId);
    expect(shownAsConfirmed(s.state, covered)).toBe("Lucia");
    expect(asksAbout(s.state, covered)).toBe(false);
    const after = removed(s.state, ids.lucia);
    expect(getAnswer(after, covered).confirmed?.value).toEqual([ids.lucia]); // history is never destroyed
    expect.soft(shownAsConfirmed(after, covered)).toBeNull();
    expect.soft(asksAbout(after, covered)).toBe(true);
    expect.soft(confirmedCount(after, "step_5")).toBe(confirmedCount(s.state, "step_5") - 1);
  });

  it("4. a pending coverage reference cannot be confirmed after the person was removed", () => {
    const { s, ids, covered } = coverage();
    s.propose(covered.fieldId, [ids.lucia], covered.recordId);
    const candidate = getAnswer(s.state, covered).candidate!.candidateId;
    const confirm = (state: FormState) => confirmAnswer(reg, state, covered, candidate, { asOf: SYNTHETIC_AS_OF });
    expect(confirm(s.state).ok).toBe(true); // valid while Lucia is listed
    const after = removed(s.state, ids.lucia);
    expect.soft(confirm(after)).toMatchObject({ ok: false, code: "UNKNOWN_RECORD" });
    expect(getAnswer(after, covered).confirmed).toBeNull();
  });

  it("5. a pending other-income type does not cover the type chosen for the household", () => {
    const { scenario: s, ids } = syntheticHousehold();
    s.set("income.other_types", ["pensions"]);
    const record = s.add("other_income", { parentId: ids.daniel });
    s.propose("other_income.type", "pensions", record);
    const uncovered = () => planQuestions(reg, s.state).some((i) => i.kind === "add_record" && i.groupId === "other_income" && i.missingOptions.includes("pensions"));
    expect.soft(uncovered()).toBe(true);
    expect.soft(setCollection(reg, s.state, "other_income", "complete").ok).toBe(false);
    s.confirm("other_income.type", record);
    expect(uncovered()).toBe(false);
    expect(setCollection(reg, s.state, "other_income", "complete").ok).toBe(true);
  });

  it("6. an authorized representative is asked about the applicant, not about themselves", () => {
    const household = (role: string) => {
      const s = scenario(reg).setAll(null, { "parties.respondent_role": role, "parties.contact_is_person_1": true, "applicant.first_name": "Maria" });
      const person1 = s.add(HOUSEHOLD, { tag: "person_1" });
      s.set("person.first_name", "Maria", person1);
      return (fieldId: string, own = true) => questionText(reg, s.state, at(fieldId, own ? person1 : null));
    };
    expect(household("contact_person")("person.is_pregnant")).toBe("Are you pregnant?");
    const ask = household("authorized_representative");
    expect.soft(ask("person.date_of_birth")).toBe("What is Maria's date of birth?");
    expect.soft(ask("person.is_pregnant")).toBe("Is Maria pregnant?");
    expect.soft(ask("person.wants_health_coverage")).toBe("Does Maria want health coverage?");
    expect.soft(ask("applicant.phone", false)).toBe("What is the best phone number to reach Maria?");
  });

  it("7. a confirmed dependent answer needs review when its branch applies again", () => {
    const { scenario: s, ids } = syntheticHousehold();
    const gate = "person.wants_health_coverage";
    const dependent = at("person.is_pregnant", ids.maria);
    s.set(dependent.fieldId, false, ids.maria);
    expect(shownAsConfirmed(s.state, dependent)).toBe("No");
    s.set(gate, false, ids.maria);
    expect(shownAsConfirmed(s.state, dependent)).toBeNull();
    s.set(gate, true, ids.maria);
    expect(getAnswer(s.state, dependent).confirmed?.value).toBe(false); // kept
    expect.soft(shownAsConfirmed(s.state, dependent)).toBeNull();
    expect.soft(asksAbout(s.state, dependent)).toBe(true);
    s.set(dependent.fieldId, true, ids.maria);
    expect(shownAsConfirmed(s.state, dependent)).toBe("Yes");
  });
});

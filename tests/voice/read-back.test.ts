import { describe, expect, it } from "vitest";
import { buildReadBack, saysBack, speakable, statement } from "@/core/voice/read-back";
import { type FieldView, projectApplication } from "@/core/application/view";
import { voiceSupport } from "@/core/voice/grounding";
import { ohioMedicaidRegistry as reg } from "@forms/ohio-medicaid/2025-11";
import { scenario } from "@forms/ohio-medicaid/2025-11/synthetic-application";
import { everyBranchOpen } from "../application/every-field";
import { fieldOf, household, type view } from "./fixtures";

const { ids } = household;
const names = ["Maria", "Daniel", "Lucia"];
const back = (fieldId: string, recordId: string | null, display: string, who: string | null = null) => buildReadBack(fieldOf(fieldId, recordId), display, names, who);

describe("read-back sentences", () => {
  it.each([["Do you want health coverage?", true, "you do want health coverage"], ["Do you want health coverage?", false, "you do not want health coverage"], ["Is Lucia pregnant?", false, "Lucia is not pregnant"], ["Will you file jointly with a spouse?", true, "you will file jointly with a spouse"],
    ["Is anyone in the household American Indian or Alaska Native?", false, "no one in the household is American Indian or Alaska Native"], ["Did anyone in the household leave a job in the past 90 days?", true, "someone in the household did leave a job in the past 90 days"], ["If you live with at least one child under 19, are you the main person taking care of the child?", true, null]] as const)("%s %s", (q, a, s) => expect(statement(q, a, names)).toBe(s));
  it("names are spelled; dates and money are spoken naturally", () => {
    expect(back("person.first_name", ids.lucia, "Lucia").sentence).toBe("I have Lucia, spelled L-U-C-I-A. Is that right?");
    expect(back("person.date_of_birth", ids.lucia, "11/20/2016", "Lucia").sentence).toBe("I have for Lucia: November 20, 2016. Is that right?");
    expect(back("person.relationship_to_person_1", ids.daniel, "husband", "Daniel").sentence).toBe("How is Daniel related to you? I have husband. Is that right?");
    expect(speakable(fieldOf("employment.gross_pay", ids.job1), "$1,200.00 gross")).toBe("$1,200 before taxes");
  });
});

describe("every question of the form", () => {
  const shown = (v: typeof view) => v.sections.flatMap((s) => [...s.fields, ...s.groups.flatMap((g) => g.records.flatMap((r) => r.fields))]).filter((f) => voiceSupport(f) === "voice");
  const helper = projectApplication(reg, scenario(reg, everyBranchOpen().state).set("parties.respondent_role", "helper").state);
  const own = projectApplication(reg, everyBranchOpen().state);
  const SAMPLE: Partial<Record<FieldView["dataType"], string>> = { person_name: "Surbhi", date: "03/14/1988", integer: "2", money: "$1,250.50", phone: "(614) 555-0100", email: "maria@example.org", address: "100 Sample Street, Columbus, OH 43004", text: "Blue River Cafe", record_refs: "Maria; Daniel" };
  const displays = (f: FieldView) => (f.dataType === "boolean" ? ["Yes", "No"] : f.choices.length && f.dataType !== "record_refs" ? f.choices.map((c) => c.label) : [SAMPLE[f.dataType]!]);
  it.each([["the applicant answers", own], ["a helper answers", helper]] as const)("the sentence for it is recognized as a read-back, also with a word of thanks before it: %s", (_, v) => {
    const people = v.people.map((p) => p.label);
    const missed: string[] = [];
    for (const f of shown(v)) for (const d of displays(f)) {
      const r = buildReadBack(f, d, people, f.aboutSpeaker ? null : "Daniel");
      for (const said of [r.sentence, `Got it. ${r.sentence}`, `Thank you. ${r.sentence}`]) if (!saysBack(said, r)) missed.push(`${f.key}: ${said}`);
    }
    expect(missed).toEqual([]);
    expect(shown(v).length).toBeGreaterThan(90);
  });
  it.each([["the applicant answers", own], ["a helper answers", helper]] as const)("a yes/no read-back is never taken for its opposite, nor the bare question for a read-back: %s", (_, v) => {
    const people = v.people.map((p) => p.label);
    for (const f of shown(v).filter((x) => x.dataType === "boolean")) {
      const [a, b] = [buildReadBack(f, "Yes", people, null), buildReadBack(f, "No", people, null)];
      expect([saysBack(a.sentence, b), saysBack(b.sentence, a)], f.question).toEqual([false, false]);
    }
    for (const f of shown(v).filter((x) => x.dataType !== "boolean")) expect(saysBack(`${f.question} Is that right?`, buildReadBack(f, SAMPLE[f.dataType] ?? "Blue River Cafe", people, null)), f.question).toBe(false);
  });
});

describe("whether the reply really said it", () => {
  it.each([
    ["person.first_name", "lucia", "Lucia", "I have Lucia, L, U, C, I, A. Is that right?", true], ["person.first_name", "lucia", "Lucia", "Is that right?", false], ["person.first_name", "lucia", "Lucia", "I have Luca. Is that right?", false],
    ["person.date_of_birth", "lucia", "11/20/2016", "So that's November twentieth, twenty sixteen. Correct?", true], ["person.date_of_birth", "lucia", "11/20/2016", "November 2, 2016, right?", false],
    ["person.wants_health_coverage", "lucia", "No", "I have: Lucia does not want health coverage. Is that right?", true], ["person.wants_health_coverage", "lucia", "No", "I have: Lucia does want health coverage. Is that right?", false], ["person.wants_health_coverage", "lucia", "Yes", "Okay, is that right?", false],
    ["employment.gross_pay", "job1", "$850.00 gross", "I have eight hundred fifty dollars before taxes. Is that right?", true], ["employment.gross_pay", "job1", "$850.00 gross", "I have $815 before taxes.", false],
    ["employment.pay_frequency", "job1", "Biweekly", "So you're paid biweekly. Is that right?", true], ["applicant.phone", null, "(614) 555-0100", "I have 614-555-0100. Right?", true],
    ["income.employment_statuses", null, "Employed; Self-Employed", "I have employed, and self-employed. Is that right?", true], ["income.employment_statuses", null, "Employed; Self-Employed", "I have employed. Is that right?", false],
    ["person.sex", "lucia", "Female", "Is Lucia's sex male or female?", false], ["person.sex", "lucia", "Female", "Is Lucia's sex male or female? I have Female. Is that right?", true], ["income.employment_statuses", null, "Employed", "I have employed, and self-employed. Is that right?", false],
    ["person.relationship_to_person_1", "lucia", "Daughter", "How is Lucia related to you? I have daughter. Is that right?", true], ["person.relationship_to_person_1", "lucia", "Daughter", "How is Lucia related to you? Is that right?", false],
    ["applicant.home_address", null, "100 Sample Street, 2B, Columbus, OH 43004, Franklin County", "I have 100 Sample Street, 2B, Columbus, Ohio 43004, Franklin County. Is that right?", true],
    // TASK-003D.1: found by independent review
    ["applicant.home_address", null, "100 Sample Street, Columbus, OH 43004", "I have 101 Sample Street, Columbus, Ohio 43004. Is that right?", false], ["applicant.home_address", null, "100 Sample Street, Columbus, OH 43004", "I have one hundred Sample St., Columbus, Ohio, 4 3 0 0 4. Is that right?", true],
    ["applicant.home_address", null, "100 Sample Street, Columbus, OH 43004", "I have 100 Sample Street, Columbus, Ohio 43040. Is that right?", false], ["applicant.home_address", null, "100 Sample Street, Columbus, OH 43004", "I have 100 Sample Street, Columbus, Ohio. Is that right?", false],
    ["applicant.home_address", null, "100 Sample Street, 2B, Columbus, OH 43004", "I have 100 Sample Street, Columbus, Ohio 43004. Is that right?", false], ["applicant.home_address", null, "100 Sample Street, 2B, Columbus, OH 43004", "I have 100 Sample Street, 3B, Columbus, Ohio 43004. Is that right?", false],
    ["applicant.home_address", null, "100 Sample Street, 2B, Columbus, OH 43004", "I have 100 Sample Street, apartment 2-B, Columbus, Ohio 43004. Is that right?", true], ["applicant.home_address", null, "100 Sample Street, Columbus, OH 43004", "I have 100 North Sample Street, Columbus, Ohio 43004. Is that right?", false],
    ["applicant.home_address", null, "100 Sample Street, Columbus, OH 43004", "I have 100 Sample Street, Cleveland, Ohio 43004. Is that right?", false], ["applicant.home_address", null, "100 Sample Street, Columbus, OH 43004", "I have 100 Sample Street, Columbus, Ohio 43004, or 200 Sample Street. Is that right?", false], ["applicant.home_address", null, "101 Fifth Avenue, Columbus, OH 43004", "I have one oh one 5th Ave, Columbus, Ohio 43004. Is that right?", true],
    ["person.first_name", "lucia", "Lucia", "I have Lucia. Is that right?", false], ["person.first_name", "lucia", "Lucia", "I have Lucia, spelled L-U-C-A. Is that right?", false], ["person.first_name", "lucia", "Lucia", "I have Lucia or Lucy, spelled L-U-C-I-A. Is that right?", false], ["person.first_name", "lucia", "Lucia", "Lucia, L. U. C. I. A. Is that correct?", true],
    ["person.date_of_birth", "lucia", "11/20/2016", "I have November 20, 2016, or November 21, 2016. Is that right?", false], ["person.date_of_birth", "lucia", "11/20/2016", "I have November 20. Is that right?", false],
    ["employment.gross_pay", "job1", "$850.00 gross", "I have $850. Is that right?", false], ["employment.gross_pay", "job1", "$850.00 gross", "I have $850 after taxes. Is that right?", false], ["employment.gross_pay", "job1", "$850.00 gross", "I have $850 before taxes, or $900. Is that right?", false],
    ["applicant.phone", null, "(614) 555-0100", "I have 614-555-0101. Right?", false], ["applicant.phone", null, "(614) 555-0100", "I have 1-614-555-0100. Right?", true], ["employment.pay_frequency", "job1", "Biweekly", "I have biweekly, or monthly. Is that right?", false],
    ["income.employment_statuses", null, "Employed; Self-Employed", "I have employed, self-employed, and not employed. Is that right?", false], ["person.wants_health_coverage", "lucia", "Yes", "I have: Daniel does want health coverage. Is that right?", false], ["person.wants_health_coverage", "lucia", "No", "I have: Lucia and Daniel do not want health coverage. Is that right?", false],
  ] as [string, "lucia" | "job1" | null, string, string, boolean][])("%s %s %s: %s", (f, r, display, said, yes) => expect(saysBack(said, back(f, r && ids[r], display))).toBe(yes));
});

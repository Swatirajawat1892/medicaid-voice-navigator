import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  activeRecords, addRecord, calculateProgress, collectionIssues, confirmAnswer, createEvaluator, createFormRegistry, type FieldAddress, fieldState, type FormState, getAnswer, markNotApplicable, nextQuestion,
  planQuestions, projectExplanation, projectReview, proposeAnswer, questionText, reaffirmAnswer, recordLabel, referenceChoices, rejectCandidate, removalImpact, removeRecord, reviewFlags, setAside, setCollection,
} from "@/core/form-engine";
import { ohioMedicaidForm, ohioMedicaidRegistry as reg } from "@forms/ohio-medicaid/2025-11";
import { scenario, syntheticHousehold, SYNTHETIC_AS_OF } from "@forms/ohio-medicaid/2025-11/synthetic-application";

/** One block per finding of the independent review of TASK-003A. */
const at = (fieldId: string, recordId: string | null = null): FieldAddress => ({ fieldId, recordId });
const HH = "household_member";
const asOf = { asOf: SYNTHETIC_AS_OF };
const ok = <T extends { ok: boolean }>(r: T) => {
  if (!r.ok) throw new Error(JSON.stringify(r));
  return r as Extract<T, { ok: true }>;
};
const remove = (state: FormState, id: string) => scenario(reg, ok(removeRecord(reg, state, id)).state);
const flags = (state: FormState, a: FieldAddress) => reviewFlags(reg, state, a, createEvaluator(reg, state)).map((f) => f.code);
const stateOf = (state: FormState, a: FieldAddress) => fieldState(reg, state, a, createEvaluator(reg, state));
const progress = (state: FormState, section: string) => calculateProgress(reg, state).sections.find((s) => s.sectionId === section)!;
const entry = (state: FormState, a: FieldAddress) => projectReview(reg, state).sections.flatMap((s) => s.entries).find((e) => e.address.fieldId === a.fieldId && e.address.recordId === a.recordId)!;
const complete = (state: FormState, g: string) => createEvaluator(reg, state).collectionComplete(g);

describe("1. household invariants", () => {
  it("an additional person alone does not complete the household", () => {
    const s = scenario(reg);
    s.add(HH, { tag: "additional" });
    expect(setCollection(reg, s.state, HH, "complete")).toEqual({ ok: false, code: "MISSING_REQUIRED_TAG" });
    s.add(HH, { tag: "person_1" });
    expect(setCollection(reg, s.state, HH, "complete").ok).toBe(true);
  });
  it("removing Person 1 reopens the household and asks for a new Person 1 first", () => {
    const { scenario: s, ids } = syntheticHousehold();
    expect(complete(s.state, HH)).toBe(true);
    const r = remove(s.state, ids.maria);
    expect(r.state.collections[HH]).toBe("open");
    expect(setCollection(reg, r.state, HH, "complete")).toEqual({ ok: false, code: "MISSING_REQUIRED_TAG" });
    expect(planQuestions(reg, r.state).find((i) => i.section === "step_2")).toMatchObject({ kind: "add_record", groupId: HH, tag: "person_1", text: "Add Person 1." });
    expect(progress(r.state, "step_2").openLists).toContain(HH);
    r.add(HH, { tag: "person_1" });
    expect(setCollection(reg, r.state, HH, "complete").ok).toBe(true);
    // Nobody is promoted to Person 1 automatically.
    expect(r.state.records[ids.daniel]!.tag).toBe("additional");
  });
  it("a stored 'complete' that contradicts the records is not believed, nor are two Persons 1", () => {
    const s = scenario(reg);
    const id = s.add(HH, { tag: "additional" });
    const forged: FormState = { ...s.state, collections: { [HH]: "complete" } };
    expect(complete(forged, HH)).toBe(false);
    expect(createEvaluator(reg, forged).section("appendix_d")).toBe("undetermined");
    const p1 = { ...s.state.records[id]!, tag: "person_1" };
    const twice: FormState = { ...s.state, records: { [id]: p1, hm_0009: { ...p1, recordId: "hm_0009", seq: 9 } } };
    expect(collectionIssues(reg, twice, HH, createEvaluator(reg, twice))).toEqual([{ code: "DUPLICATE_TAG", tag: "person_1" }]);
  });
  it("a definition cannot require a tag it does not declare", () => {
    const groups = ohioMedicaidForm.groups.map((g) => (g.id === HH ? { ...g, requiredTags: ["person_9"] } : g));
    expect(() => createFormRegistry({ ...ohioMedicaidForm, groups })).toThrow(/required tag person_9 is not declared/);
  });
});

describe("2. referential integrity", () => {
  const withCoverage = () => {
    const { scenario: s, ids } = syntheticHousehold();
    s.set("income.anyone_left_job", true).set("income.people_who_left_job", [ids.daniel, ids.lucia]).set("coverage.anyone_enrolled", true);
    const cov = s.add("current_coverage");
    s.set("current_coverage.type", "medicaid", cov).set("current_coverage.covered_people", [ids.lucia], cov).close("current_coverage");
    return { s, ids, cov };
  };
  it("flags confirmed references to a removed person, keeps the value, and stops counting it", () => {
    const { s, ids, cov } = withCoverage();
    const covered = at("current_coverage.covered_people", cov);
    const left = at("income.people_who_left_job");
    const before = progress(s.state, "step_5").confirmed;
    const r = remove(s.state, ids.lucia).state;
    for (const a of [covered, left]) {
      expect(flags(r, a)).toEqual(["INVALID_REFERENCE"]);
      expect(stateOf(r, a)).toBe("needs_review");
    }
    expect(getAnswer(r, covered).confirmed!.value).toEqual([ids.lucia]);
    expect(entry(r, covered)).toMatchObject({ confirmed: null, previous: "Lucia (removed)", state: "needs_review" });
    expect(entry(r, left)).toMatchObject({ confirmed: null, previous: "Daniel; Lucia (removed)" });
    expect(progress(r, "step_5")).toMatchObject({ confirmed: before - 1, needsReview: [covered], complete: false });
    expect(planQuestions(reg, r)).toContainEqual(expect.objectContaining({ kind: "review", address: left }));
  });
  it("an invalid reference cannot be reaffirmed, only replaced; the old value stays in history", () => {
    const { s, ids } = withCoverage();
    const left = at("income.people_who_left_job");
    const r = remove(s.state, ids.lucia);
    expect(reaffirmAnswer(reg, r.state, left, asOf)).toMatchObject({ ok: false, code: "UNKNOWN_RECORD" });
    r.set("income.people_who_left_job", [ids.daniel]);
    expect(flags(r.state, left)).toEqual([]);
    expect(getAnswer(r.state, left).history.map((h) => h.value)).toEqual([[ids.daniel, ids.lucia]]);
  });
  it("a pending reference to a removed person is asked again, not offered for confirmation", () => {
    const { s, ids } = withCoverage();
    s.propose("income.people_who_left_job", [ids.daniel]);
    const r = remove(s.state, ids.daniel).state;
    expect(planQuestions(reg, r)).toContainEqual(expect.objectContaining({ kind: "answer", address: at("income.people_who_left_job"), needsClarification: true, problem: "UNKNOWN_RECORD" }));
  });
  it("a person's jobs, income and expenses go with them, and their lists reopen when nothing is left", () => {
    const { scenario: s, ids } = syntheticHousehold();
    s.set("employment.pay_frequency", "weekly", ids.job2).close("employment").close("self_employment");
    s.set("expenses.types", ["support"]);
    const exp = s.add("expense", { parentId: ids.maria });
    s.set("expense.type", "support", exp).close("expense");
    const r = remove(s.state, ids.maria).state;
    expect(activeRecords(r, "employment")).toEqual([]);
    expect([complete(r, "employment"), complete(r, "expense"), complete(r, "self_employment")]).toEqual([false, false, true]);
    expect(getAnswer(r, at("employment.employer_name", ids.job1)).confirmed!.value).toBe("Sample Bakery");
  });
  it("answers relative to Person 1 are reviewed when Person 1 is replaced, not when first added", () => {
    const first = scenario(reg).set("parties.respondent_role", "contact_person").set("parties.contact_is_person_1", true);
    first.add(HH, { tag: "person_1" });
    expect(flags(first.state, at("parties.contact_is_person_1"))).toEqual([]);

    const { scenario: s, ids } = syntheticHousehold();
    const r = remove(s.state, ids.maria);
    r.add(HH, { tag: "person_1" });
    for (const a of [at("person.relationship_to_person_1", ids.daniel), at("person.lives_with_person_1", ids.lucia), at("parties.contact_is_person_1")]) expect(flags(r.state, a), a.fieldId).toEqual(["PRIMARY_PERSON_CHANGED"]);
    expect(flags(r.state, at("person.date_of_birth", ids.daniel))).toEqual([]);
    const kept = ok(reaffirmAnswer(reg, r.state, at("person.relationship_to_person_1", ids.daniel), asOf)).state;
    expect(stateOf(kept, at("person.relationship_to_person_1", ids.daniel))).toBe("confirmed");
  });
  it("previews a removal without changing anything", () => {
    const { s, ids, cov } = withCoverage();
    const before = structuredClone(s.state);
    const i = removalImpact(reg, s.state, ids.lucia)!;
    expect(i.references).toEqual([{ address: at("income.people_who_left_job"), state: "confirmed" }, { address: at("current_coverage.covered_people", cov), state: "confirmed" }].sort((a, b) => (a.address.recordId ?? "~") < (b.address.recordId ?? "~") ? -1 : 1));
    expect(i.confirmedAnswers).toBeGreaterThan(10);
    expect(removalImpact(reg, s.state, ids.maria)).toMatchObject({ records: [ids.job1, ids.job2], reopenedLists: [HH] });
    expect(removalImpact(reg, s.state, "hm_9999")).toBeNull();
    expect(s.state).toEqual(before);
  });
});

describe("3. confirmation-time validation", () => {
  const candidate = (state: FormState, a: FieldAddress) => getAnswer(state, a).candidate!.candidateId;
  it("refuses a candidate whose referenced person was removed, and keeps the earlier confirmed value", () => {
    const { scenario: s, ids } = syntheticHousehold();
    s.set("income.anyone_left_job", true).set("income.people_who_left_job", [ids.daniel]).propose("income.people_who_left_job", [ids.lucia]);
    const a = at("income.people_who_left_job");
    const r = remove(s.state, ids.lucia).state;
    const before = structuredClone(r);
    expect(confirmAnswer(reg, r, a, candidate(r, a), asOf)).toMatchObject({ ok: false, code: "UNKNOWN_RECORD" });
    expect(r).toEqual(before);
    expect(getAnswer(r, a).confirmed!.value).toEqual([ids.daniel]);
    const dropped = ok(rejectCandidate(reg, r, a)).state;
    expect(stateOf(dropped, a)).toBe("confirmed");
  });
  it("checks dates against the day of confirmation", () => {
    const s = scenario(reg);
    const id = s.add(HH, { tag: "person_1" });
    const a = at("person.date_of_birth", id);
    s.propose("person.date_of_birth", "2026-12-10", id);
    expect(confirmAnswer(reg, s.state, a, candidate(s.state, a), { asOf: "2026-12-01" })).toMatchObject({ ok: false, code: "DATE_IN_FUTURE" });
    expect(confirmAnswer(reg, s.state, a, candidate(s.state, a))).toMatchObject({ ok: false, code: "AS_OF_REQUIRED" });
    expect(confirmAnswer(reg, s.state, a, candidate(s.state, a), asOf).ok).toBe(true);
  });
  it("refuses a candidate whose branch closed, whose option is gone, or whose source may not answer", () => {
    const s = scenario(reg).set("applicant.wants_email", true).propose("applicant.email", "a@example.org").set("applicant.wants_email", false);
    const email = at("applicant.email");
    expect(confirmAnswer(reg, s.state, email, candidate(s.state, email), asOf)).toMatchObject({ ok: false, code: "FIELD_NOT_APPLICABLE" });

    const q = scenario(reg).propose("parties.respondent_role", "helper");
    const role = at("parties.respondent_role");
    const old = structuredClone(q.state);
    old.answers["parties.respondent_role"]!.candidate!.value = "retired_option";
    expect(confirmAnswer(reg, old, role, candidate(old, role), asOf)).toMatchObject({ ok: false, code: "UNKNOWN_OPTION" });

    const e = scenario(reg).set("coverage.job_coverage_offered", true);
    const job = e.add("employer_coverage");
    const a = at("employer_coverage.meets_minimum_value", job);
    e.propose(a.fieldId, true, job);
    const forged = structuredClone(e.state);
    forged.answers[`${job}/${a.fieldId}`]!.candidate!.provenance = { source: "user_statement" };
    expect(confirmAnswer(reg, forged, a, candidate(forged, a), asOf)).toMatchObject({ ok: false, code: "EXTERNAL_PARTY_REQUIRED" });
  });
});

describe("4. collection completeness", () => {
  it("removing below the minimum reopens the list everywhere", () => {
    const { scenario: s, ids } = syntheticHousehold();
    s.close("self_employment");
    const r = remove(s.state, ids.work).state;
    expect(r.collections.self_employment).toBe("open");
    expect(progress(r, "step_3").openLists).toContain("self_employment");
    expect(planQuestions(reg, r)).toContainEqual(expect.objectContaining({ kind: "add_record", groupId: "self_employment" }));
  });
  it("a pending type does not cover a chosen option", () => {
    const { scenario: s, ids } = syntheticHousehold();
    s.set("income.other_types", ["pensions"]);
    const rec = s.add("other_income", { parentId: ids.daniel });
    s.propose("other_income.type", "pensions", rec);
    expect(setCollection(reg, s.state, "other_income", "complete")).toEqual({ ok: false, code: "UNCOVERED_OPTIONS" });
    s.confirm("other_income.type", rec).close("other_income");
    expect(complete(s.state, "other_income")).toBe(true);
    // Choosing another type, or removing the record, makes it incomplete again.
    expect(complete(scenario(reg, s.state).set("income.other_types", ["pensions", "ssdi"]).state, "other_income")).toBe(false);
    expect(complete(remove(s.state, rec).state, "other_income")).toBe(false);
  });
  it("a list that stopped applying has to be completed again", () => {
    const { scenario: s } = syntheticHousehold();
    s.close("self_employment").set("income.employment_statuses", ["employed"]).set("income.employment_statuses", ["employed", "self_employed"]);
    expect(complete(s.state, "self_employment")).toBe(false);
    expect(planQuestions(reg, s.state)).toContainEqual(expect.objectContaining({ kind: "more_records", groupId: "self_employment" }));
    expect(setCollection(reg, scenario(reg).set("income.employment_statuses", ["not_employed"]).state, "employment", "complete")).toEqual({ ok: false, code: "NOT_APPLICABLE" });
  });
});

describe("5. respondent-aware wording", () => {
  const ask = (s: ReturnType<typeof scenario>, f: string, r: string | null = null) => questionText(reg, s.state, at(f, r));
  const as = (role: string, same: boolean) => {
    const s = scenario(reg).set("parties.respondent_role", role).set("parties.contact_is_person_1", same).set("applicant.first_name", "Maria");
    const p1 = s.add(HH, { tag: "person_1" });
    const other = s.add(HH, { tag: "additional" });
    s.set("person.first_name", "Maria", p1).set("person.first_name", "Daniel", other);
    return { s, p1, other };
  };
  it("the contact answering as Person 1 is 'you'", () => {
    const { s, p1, other } = as("contact_person", true);
    expect(ask(s, "person.is_pregnant", p1)).toBe("Are you pregnant?");
    expect(ask(s, "person.is_pregnant", other)).toBe("Is Daniel pregnant?");
    expect(ask(s, "person.relationship_to_person_1", other)).toBe("How is Daniel related to you?");
    expect(ask(s, "applicant.phone")).toBe("What is the best phone number to reach you?");
  });
  it.each(["authorized_representative", "helper"])("%s is never addressed as the applicant", (role) => {
    const { s, p1, other } = as(role, true);
    expect(ask(s, "person.is_pregnant", p1)).toBe("Is Maria pregnant?");
    expect(ask(s, "person.relationship_to_person_1", other)).toBe("How is Daniel related to Maria?");
    expect(ask(s, "applicant.phone")).toBe("What is the best phone number to reach Maria?");
  });
  it("a contact who is not Person 1 is 'you' only for the contact questions", () => {
    const { s, p1 } = as("contact_person", false);
    expect(ask(s, "person.is_pregnant", p1)).toBe("Is Maria pregnant?");
    expect(ask(s, "applicant.is_homeless")).toBe("Are you currently homeless?");
  });
  it("wording stays neutral until the answer is confirmed, and after Person 1 is replaced", () => {
    const s = scenario(reg).propose("parties.respondent_role", "contact_person");
    expect(ask(s, "applicant.first_name")).toBe("What is the contact person's first name?");
    const { s: t, p1 } = as("contact_person", true);
    const r = remove(t.state, p1);
    const next = r.add(HH, { tag: "person_1" });
    expect(ask(r, "person.is_pregnant", next)).toBe("Is Person 1 pregnant?");
  });
  it("no neutral wording says 'you', except the question that asks who is answering", () => {
    const bad = ohioMedicaidForm.fields.filter((f) => f.implementation === "implemented" && /\byou(rs?)?\b/i.test(f.question.default) && f.id !== "parties.respondent_role");
    expect(bad.map((f) => f.id)).toEqual([]);
  });
  it("two people with the same first name are told apart", () => {
    const { s, p1 } = as("helper", true);
    const twin = s.add(HH, { tag: "additional" });
    s.set("person.first_name", "maria", twin);
    expect([recordLabel(reg, s.state, p1), recordLabel(reg, s.state, twin)]).toEqual(["Maria (Person 1)", "maria (Person 3)"]);
  });
});

describe("6. branch reactivation", () => {
  const gate = "person.wants_health_coverage";
  const pregnant = "person.is_pregnant";
  it("keeps the value, flags it when the branch returns, and stops counting it until reviewed", () => {
    const { scenario: s, ids } = syntheticHousehold();
    const a = at(pregnant, ids.maria);
    s.set(pregnant, false, ids.maria);
    const counted = progress(s.state, "step_2").confirmed;
    s.set(gate, false, ids.maria);
    expect(stateOf(s.state, a)).toBe("not_applicable");
    expect(getAnswer(s.state, a).confirmed!.value).toBe(false);
    s.set(gate, true, ids.maria);
    expect(flags(s.state, a)).toEqual(["BRANCH_REACTIVATED"]);
    expect(entry(s.state, a)).toMatchObject({ confirmed: null, previous: "No", state: "needs_review" });
    expect(progress(s.state, "step_2").confirmed).toBeLessThan(counted);
    const plan = planQuestions(reg, s.state).filter((i) => "address" in i && i.address.recordId === ids.maria && i.address.fieldId === pregnant);
    expect(plan).toMatchObject([{ kind: "review", text: "Are you pregnant?" }]);

    const kept = ok(reaffirmAnswer(reg, s.state, a, asOf)).state;
    expect(stateOf(kept, a)).toBe("confirmed");
    expect(reaffirmAnswer(reg, kept, a, asOf)).toMatchObject({ ok: false, code: "NOTHING_TO_REVIEW" });
    s.set(pregnant, true, ids.maria);
    expect(getAnswer(s.state, a)).toMatchObject({ status: "confirmed", history: [{ value: false }] });
    expect(flags(s.state, a)).toEqual([]);
  });
  it("rejecting a correction does not clear the flag; 'I don't know' keeps the old value in history", () => {
    const s = scenario(reg).set("applicant.wants_email", true).set("applicant.email", "a@example.org").set("applicant.wants_email", false).set("applicant.wants_email", true);
    const a = at("applicant.email");
    const dropped = ok(rejectCandidate(reg, s.propose("applicant.email", "b@example.org").state, a)).state;
    expect(flags(dropped, a)).toEqual(["BRANCH_REACTIVATED"]);
    const later = ok(setAside(reg, dropped, a, "deferred")).state;
    expect(getAnswer(later, a)).toMatchObject({ status: "deferred", confirmed: null, history: [{ value: "a@example.org" }] });
  });
  it("a stated 'does not apply to me' is reviewed too", () => {
    const { scenario: s, ids } = syntheticHousehold();
    const a = at("person.main_caregiver_of_child", ids.maria);
    const r = scenario(reg, ok(markNotApplicable(reg, s.state, a)).state).set(gate, false, ids.maria).set(gate, true, ids.maria);
    expect(stateOf(r.state, a)).toBe("needs_review");
    expect(stateOf(ok(reaffirmAnswer(reg, r.state, a, asOf)).state, a)).toBe("not_applicable");
  });
  it("an open dependency alone does not flag anything", () => {
    const { scenario: s, ids } = syntheticHousehold();
    s.set("application.health_programs", ["long_term_care"]);
    const car = s.add("vehicle", { parentId: ids.maria });
    s.set("vehicle.make", "Example", car).set("application.health_programs", ["families"]);
    // Appendix E closed because the household list is complete and nobody needs it.
    expect(getAnswer(s.state, at("vehicle.make", car)).recheck).toBe("BRANCH_REACTIVATED");
    const t = syntheticHousehold();
    t.scenario.set(pregnant, false, t.ids.maria).add(HH, { tag: "additional" });
    expect(flags(t.scenario.state, at(pregnant, t.ids.maria))).toEqual([]);
  });
  it("a branch closed by removing a person is flagged when it returns", () => {
    const { scenario: s, ids } = syntheticHousehold();
    s.set("person.daily_activity_limitation", true, ids.lucia);
    const car = s.add("vehicle", { parentId: ids.maria });
    s.set("vehicle.make", "Example", car);
    const r = remove(s.state, ids.lucia);
    expect(createEvaluator(reg, r.state).section("appendix_e")).toBe("not_applicable");
    r.set("person.daily_activity_limitation", true, ids.maria);
    expect(flags(r.state, at("vehicle.make", car))).toEqual(["BRANCH_REACTIVATED"]);
  });
});

describe("7. trace privacy", () => {
  it("the metadata projection contains no values, results, record IDs or counts", () => {
    const { scenario: s, ids } = syntheticHousehold();
    s.set("person.is_pregnant", true, ids.maria);
    const e = createEvaluator(reg, s.state);
    const a = at("person.babies_expected", ids.maria);
    const full = e.explain(a).trace;
    expect(JSON.stringify(full)).toContain("(is true)");
    const safe = projectExplanation(a, e.mode, full);
    expect(safe.fieldId).toBe("person.babies_expected");
    expect(safe.trace.at(-1)).toEqual({ op: "field person.babies_expected", fieldId: "person.is_pregnant", open: false, children: [] });
    const anyPerson = projectExplanation(at("application.health_programs"), "confirmed", [e.rule(reg.sections.get("appendix_e")!.applicability, null)]);
    for (const p of [safe, anyPerson]) {
      const text = JSON.stringify(p);
      expect(text).not.toMatch(/hm_|result|applicab|detail|Maria|families|aged_blind/);
      expect(text).not.toMatch(/"(true|false|unknown)"|: ?true,"(?!fieldId|children)/);
    }
    expect(anyPerson.trace[0]!.children[1]).toEqual({ op: "anyRecord", groupId: HH, children: [] });
  });
  it("only the developer playground uses full traces", () => {
    const files = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((x) => (x.isDirectory() ? files(path.join(d, x.name)) : /\.tsx?$/.test(x.name) ? [path.join(d, x.name)] : []));
    const users = files("src").filter((f) => !f.startsWith("src/core/form-engine") && /\bTraceNode\b|\.explain\(|form-engine\/rule-evaluator/.test(readFileSync(f, "utf8")));
    expect(users).toEqual(["src/components/form-engine/Playground.tsx"]);
  });
});

describe("8. source ambiguities stay open", () => {
  it("the Person 2 pregnancy date carries an open issue for Person 2 only, and blocks completion", () => {
    const { scenario: s, ids } = syntheticHousehold();
    s.setAll(ids.daniel, { "person.wants_health_coverage": true, "person.is_pregnant": true }).setAll(ids.maria, { "person.is_pregnant": true }).set("person.expected_due_date", "2027-03-01", ids.daniel);
    const issue = (id: string) => entry(s.state, at("person.expected_due_date", id)).openIssues.map((i) => i.id);
    expect([issue(ids.maria), issue(ids.daniel)]).toEqual([[], ["person_2_pregnancy_date"]]);
    expect(entry(s.state, at("person.expected_due_date", ids.daniel)).label).toBe("Pregnancy end date");
    const p = progress(s.state, "step_2");
    expect(p.openIssues.map((i) => i.id)).toContain("person_2_pregnancy_date");
    expect(p.complete).toBe(false);
  });
  it("'recently pregnant' is asked without a timeframe", () => {
    const f = reg.field("person.recently_pregnant")!;
    expect(`${f.question.default} ${f.question.self} ${f.help ?? ""}`).not.toMatch(/\d|month|year|week|day/i);
    expect(f.openIssues).toHaveLength(1);
  });
  it("activating Appendix E lists nobody, not even the person who triggered it", () => {
    const { scenario: s, ids } = syntheticHousehold();
    s.set("person.daily_activity_limitation", true, ids.lucia);
    expect(activeRecords(s.state, "abd_person")).toEqual([]);
    expect(reg.group("abd_person")!.deliberateSelection).toBe(true);
  });
  it("Step 5 Q1 covers only people who want coverage; the job-offer question covers everyone and is separate", () => {
    const { scenario: s, ids } = syntheticHousehold();
    s.set("coverage.anyone_enrolled", true);
    const cov = s.add("current_coverage");
    const f = reg.field("current_coverage.covered_people")!;
    const propose = (id: string) => proposeAnswer(reg, s.state, at(f.id, cov), [id], { provenance: { source: "developer_test" }, ...asOf });
    expect(referenceChoices(reg, s.state, f, createEvaluator(reg, s.state))).toEqual([ids.maria, ids.lucia]);
    expect(propose(ids.daniel)).toMatchObject({ ok: false, code: "REFERENCE_OUT_OF_SCOPE" }); // not applying
    expect(propose(ids.lucia).ok).toBe(true);
    s.set(f.id, [ids.lucia], cov).set("person.wants_health_coverage", false, ids.lucia);
    expect(flags(s.state, at(f.id, cov))).toEqual(["INVALID_REFERENCE"]);
    for (const enrolled of [true, false]) {
      s.set("coverage.anyone_enrolled", enrolled);
      expect(createEvaluator(reg, s.state).field(at("coverage.job_coverage_offered"))).toBe("applicable");
      expect(getAnswer(s.state, at("coverage.job_coverage_offered")).status).toBe("unanswered");
    }
  });
  it("the first question of an empty application is still who is answering", () => {
    expect(nextQuestion(reg, scenario(reg).state)).toMatchObject({ address: at("parties.respondent_role") });
    expect(ok(addRecord(reg, scenario(reg).state, { groupId: HH, tag: "person_1" })).recordId).toBe("hm_0001");
  });
});

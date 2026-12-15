import { describe, expect, it } from "vitest";
import {
  addRecord, type Applicability, calculateProgress, createEvaluator, createFormState, getAnswer, markNotApplicable, nextQuestion, planQuestions, projectReview, proposeAnswer, removeRecord, setAside,
} from "@/core/form-engine";
import { ohioMedicaidForm, ohioMedicaidRegistry as reg } from "@forms/ohio-medicaid/2025-11";
import { scenario, syntheticHousehold, SYNTHETIC_AS_OF } from "@forms/ohio-medicaid/2025-11/synthetic-application";

type S = ReturnType<typeof scenario>;
const at = (fieldId: string, recordId: string | null = null) => ({ fieldId, recordId });
const applies = (s: S, fieldId: string, recordId: string | null = null): Applicability => createEvaluator(reg, s.state).field(at(fieldId, recordId));
const section = (s: S, id: string) => createEvaluator(reg, s.state).section(id);
const propose = (s: S, fieldId: string, raw: unknown, recordId: string | null = null) => proposeAnswer(reg, s.state, at(fieldId, recordId), raw, { provenance: { source: "developer_test" }, asOf: SYNTHETIC_AS_OF });
const person = (tag: "person_1" | "additional" = "person_1") => {
  const s = scenario(reg);
  return { s, id: s.add("household_member", { tag }) };
};
/** Person fields the form puts after the coverage question, up to race. */
const behindCoverage = ohioMedicaidForm.fields.filter((f) => f.scope.kind === "group" && f.scope.groupId === "household_member");
const gateIndex = behindCoverage.findIndex((f) => f.id === "person.wants_health_coverage");

describe("Step 1", () => {
  it.each([["aged_blind_disabled"], ["long_term_care"], ["medicare_premium_assistance"]])("Q19: %s activates Appendix E", (p) => {
    expect(section(scenario(reg).set("application.health_programs", ["families", p]), "appendix_e")).toBe("applicable");
  });
  it("Q19: Medicaid for families alone does not activate it, once the household is settled", () => {
    const { s, id } = person();
    s.set("application.health_programs", ["families"]);
    expect(section(s, "appendix_e")).toBe("undetermined");
    s.set("person.wants_health_coverage", false, id).close("household_member");
    expect(section(s, "appendix_e")).toBe("not_applicable");
  });
  it("mailing address and email depend on their gates; homelessness makes the home address optional, not skipped", () => {
    const s = scenario(reg);
    expect(applies(s, "applicant.mailing_address")).toBe("undetermined");
    expect(applies(s.set("applicant.mailing_address_differs", false), "applicant.mailing_address")).toBe("not_applicable");
    expect(applies(s.set("applicant.wants_email", true), "applicant.email")).toBe("applicable");
    const required = () => calculateProgress(reg, s.state).sections.find((x) => x.sectionId === "step_1")!.required;
    const before = required();
    s.set("applicant.is_homeless", true);
    expect(applies(s, "applicant.home_address")).toBe("applicable");
    expect(required()).toBe(before - 1);
  });
  it("the voter registration choice is never collected or defaulted", () => {
    expect(propose(scenario(reg), "application.voter_registration_choice", "register")).toMatchObject({ ok: false, code: "MANUAL_ONLY" });
    expect(planQuestions(reg, createFormState(reg)).some((i) => "address" in i && i.address.fieldId.includes("voter"))).toBe(false);
  });
});

describe("Step 2: tax filing", () => {
  it.each(["person_1", "additional"] as const)("%s: not filing skips a and b, never c", (tag) => {
    const { s, id } = person(tag);
    expect(applies(s, "person.files_jointly", id)).toBe("undetermined");
    expect(applies(s, "person.claimed_as_dependent", id)).toBe("applicable");
    s.set("person.plans_to_file_taxes", false, id);
    for (const f of ["person.files_jointly", "person.joint_spouse_name", "person.claims_dependents", "person.dependent_names"]) expect(applies(s, f, id), f).toBe("not_applicable");
    expect(applies(s, "person.claimed_as_dependent", id)).toBe("applicable");
    s.set("person.claimed_as_dependent", true, id);
    expect(applies(s, "person.tax_filer_name", id)).toBe("applicable");
    expect(applies(s, "person.tax_filer_relationship", id)).toBe("applicable");
  });
  it("filing opens a and b and their follow-ups", () => {
    const { s, id } = person();
    s.set("person.plans_to_file_taxes", true, id).set("person.files_jointly", true, id).set("person.claims_dependents", false, id);
    expect(applies(s, "person.joint_spouse_name", id)).toBe("applicable");
    expect(applies(s, "person.dependent_names", id)).toBe("not_applicable");
    expect(getAnswer(s.state, at("person.is_married", id)).status).toBe("unanswered"); // joint filing implies nothing
  });
});

describe("Step 2: coverage skip", () => {
  it.each([["person_1", "9-23"], ["additional", "10-24"]] as const)("%s: no coverage skips questions %s but not income", (tag, _questions) => {
    void _questions;
    const { s, id } = person(tag);
    const after = behindCoverage.slice(gateIndex + 1);
    expect(after.length).toBeGreaterThan(25);
    for (const f of after) expect(applies(s, f.id, id), f.id).toBe("undetermined");
    s.set("person.wants_health_coverage", false, id);
    for (const f of after) expect(applies(s, f.id, id), f.id).toBe("not_applicable");
    for (const f of behindCoverage.slice(0, gateIndex)) if (f.applicability.op === "always") expect(applies(s, f.id, id), f.id).toBe("applicable");
    expect(applies(s, "income.employment_statuses")).toBe("applicable");
    s.set("income.employment_statuses", ["employed"]);
    expect(applies(s, "employment.gross_pay", s.add("employment", { parentId: id }))).toBe("applicable");
  });
  it.each([
    ["person.is_pregnant", true, ["person.babies_expected", "person.expected_due_date"], ["person.recently_pregnant"]],
    ["person.is_pregnant", false, ["person.recently_pregnant"], ["person.babies_expected", "person.expected_due_date"]],
    ["person.is_us_citizen_or_national", true, ["person.is_naturalized_citizen"], ["person.has_eligible_immigration_status", "person.in_us_since_1996", "person.military_family", "person.immigration_document_id"]],
    ["person.is_us_citizen_or_national", false, ["person.has_eligible_immigration_status", "person.in_us_since_1996", "person.military_family"], ["person.is_naturalized_citizen"]],
    ["person.in_school", true, ["person.school_type", "person.school_enrollment"], []],
    ["person.in_school", false, [], ["person.school_type", "person.school_enrollment"]],
    ["person.foster_care_at_18", true, ["person.foster_care_entered", "person.foster_care_left", "person.foster_care_state"], []],
    ["person.foster_care_at_18", false, [], ["person.foster_care_entered", "person.foster_care_left", "person.foster_care_state"]],
    ["person.is_incarcerated", true, ["person.incarceration_date", "person.expected_release_date"], []],
    ["person.is_incarcerated", false, [], ["person.incarceration_date", "person.expected_release_date"]],
    ["person.benefits_in_other_state", true, ["person.benefits_other_state_where"], []],
    ["person.benefits_in_other_state", false, [], ["person.benefits_other_state_where"]],
  ] as const)("%s = %s", (gate, value, on, off) => {
    const { s, id } = person();
    s.set("person.wants_health_coverage", true, id).set(gate, value, id);
    for (const f of on) expect(applies(s, f, id), f).toBe("applicable");
    for (const f of off) expect(applies(s, f, id), f).toBe("not_applicable");
  });
  it("recent pregnancy details, immigration documents and 'other' descriptions follow their own answers", () => {
    const { s, id } = person();
    s.setAll(id, { "person.wants_health_coverage": true, "person.is_pregnant": false, "person.recently_pregnant": true, "person.is_us_citizen_or_national": false, "person.has_eligible_immigration_status": true, "person.hispanic_or_latino": ["cuban", "other"], "person.race": ["white"] });
    expect(applies(s, "person.recent_pregnancy_end_date", id)).toBe("applicable");
    expect(applies(s, "person.immigration_document_id", id)).toBe("applicable");
    expect(propose(s, "person.immigration_document_id", "X", id)).toMatchObject({ ok: false, code: "MANUAL_ONLY" });
    expect(applies(s, "person.hispanic_other", id)).toBe("applicable");
    expect(applies(s, "person.race_other", id)).toBe("not_applicable");
  });
  it("the caregiver question can be marked not applicable to a person; other questions cannot", () => {
    const { s, id } = person();
    s.set("person.wants_health_coverage", true, id);
    const r = markNotApplicable(reg, s.state, at("person.main_caregiver_of_child", id));
    expect(r.ok && getAnswer(r.state, at("person.main_caregiver_of_child", id))).toMatchObject({ status: "not_applicable", confirmed: null });
    expect(markNotApplicable(reg, s.state, at("person.is_pregnant", id))).toMatchObject({ ok: false, code: "NO_STATED_PRECONDITION" });
  });
});

describe("Step 2: people", () => {
  it("only additional people have a relationship and an address question; only Person 1 has a suffix box", () => {
    const { s, id } = person();
    const other = s.add("household_member", { tag: "additional" });
    for (const f of ["person.relationship_to_person_1", "person.lives_with_person_1"]) {
      expect(applies(s, f, id)).toBe("not_applicable");
      expect(applies(s, f, other)).toBe("applicable");
    }
    expect([applies(s, "person.suffix", id), applies(s, "person.suffix", other)]).toEqual(["applicable", "not_applicable"]);
    expect(applies(s, "person.other_address", other)).toBe("undetermined");
    expect(applies(s.set("person.lives_with_person_1", true, other), "person.other_address", other)).toBe("not_applicable");
    expect(applies(s.set("person.lives_with_person_1", false, other), "person.other_address", other)).toBe("applicable");
  });
  it("there is one Person 1, and nobody's answers reach anybody else", () => {
    const { s, id } = person();
    const other = s.add("household_member", { tag: "additional" });
    expect(addRecord(reg, s.state, { groupId: "household_member", tag: "person_1" })).toMatchObject({ ok: false, code: "TAG_IN_USE" });
    s.setAll(id, { "person.wants_health_coverage": true, "person.is_pregnant": true });
    expect(getAnswer(s.state, at("person.is_pregnant", other)).status).toBe("unanswered");
    expect(applies(s, "person.babies_expected", other)).toBe("undetermined");
    expect(applies(s.set("person.wants_health_coverage", false, other), "person.babies_expected", id)).toBe("applicable");
    expect(propose(s, "person.sex", "female", "hm_9999")).toMatchObject({ ok: false, code: "UNKNOWN_RECORD" });
  });
  it("the Step 1 contact is not copied into Person 1", () => {
    const s = scenario(reg).set("applicant.first_name", "Maria").set("parties.contact_is_person_1", true);
    const id = s.add("household_member", { tag: "person_1" });
    expect(getAnswer(s.state, at("person.first_name", id)).status).toBe("unanswered");
  });
  it("a third person activates the Appendix D pages; records are unlimited and keep their printed wording", () => {
    const { s } = person();
    const ids = Array.from({ length: 6 }, () => s.add("household_member", { tag: "additional" }));
    expect(section(s, "appendix_d")).toBe("applicable");
    const source = (id: string) => projectReview(reg, s.state).sections.find((x) => x.sectionId === "step_2")!.entries.find((e) => e.address.recordId === id && e.address.fieldId === "person.is_married")!.source!;
    expect(source(ids[0]!)).toMatchObject({ variant: "person_2", page: 8, label: "Is PERSON 2 married?" });
    expect(source(ids[5]!)).toMatchObject({ variant: "appendix_d", page: 23, label: "Is this person married?" });
    const two = person();
    two.s.add("household_member", { tag: "additional" });
    expect(section(two.s, "appendix_d")).toBe("undetermined");
    expect(section(two.s.close("household_member"), "appendix_d")).toBe("not_applicable");
  });
});

describe("Step 3: income", () => {
  const groups = (s: S) => ["employment", "self_employment"].map((g) => createEvaluator(reg, s.state).group(g));
  it("employment status opens the matching lists", () => {
    expect(groups(scenario(reg))).toEqual(["undetermined", "undetermined"]);
    expect(groups(scenario(reg).set("income.employment_statuses", ["employed"]))).toEqual(["applicable", "not_applicable"]);
    expect(groups(scenario(reg).set("income.employment_statuses", ["self_employed"]))).toEqual(["not_applicable", "applicable"]);
    expect(groups(scenario(reg).set("income.employment_statuses", ["employed", "self_employed"]))).toEqual(["applicable", "applicable"]);
  });
  it.each([["self_employed"], ["not_employed"]])("%s skips the jobs-left question, as printed; other income still applies", (status) => {
    const s = scenario(reg).set("income.employment_statuses", [status]);
    expect(applies(s, "income.anyone_left_job")).toBe("not_applicable");
    expect(applies(s, "income.other_types")).toBe("applicable");
    expect(applies(s, "expenses.types")).toBe("applicable");
  });
  it("people who left a job are references to household members", () => {
    const { s, id } = person();
    s.set("income.employment_statuses", ["employed"]).set("income.anyone_left_job", true);
    expect(propose(s, "income.people_who_left_job", ["hm_0099"])).toMatchObject({ ok: false, code: "UNKNOWN_RECORD" });
    expect(propose(s, "income.people_who_left_job", [id]).ok).toBe(true);
  });
  it("one person can have several jobs, each with its own answers", () => {
    const { scenario: s, ids } = syntheticHousehold();
    expect(s.state.records[ids.job1]!.parentId).toBe(ids.maria);
    expect(s.state.records[ids.job2]!.parentId).toBe(ids.maria);
    expect(getAnswer(s.state, at("employment.gross_pay", ids.job1)).confirmed!.value).toEqual({ currency: "USD", cents: 85000, basis: "gross" });
    expect(getAnswer(s.state, at("employment.gross_pay", ids.job2)).confirmed!.value).toEqual({ currency: "USD", cents: 30000, basis: "gross" });
    expect(addRecord(reg, s.state, { groupId: "employment" })).toMatchObject({ ok: false, code: "PARENT_REQUIRED" });
    expect(addRecord(reg, s.state, { groupId: "employment", parentId: ids.job1 })).toMatchObject({ ok: false, code: "WRONG_PARENT" });
  });
  it("removing a person makes their jobs inactive but keeps them", () => {
    const { scenario: s, ids } = syntheticHousehold();
    const r = removeRecord(reg, s.state, ids.maria);
    if (!r.ok) throw new Error(r.code);
    expect(createEvaluator(reg, r.state).record(ids.job1)).toBe("not_applicable");
    expect(projectReview(reg, r.state).inactive).toContainEqual({ address: at("employment.employer_name", ids.job1), value: "Sample Bakery", reason: "record_removed" });
  });
  it("gross pay: net pay is refused and an unstated basis needs clarification", () => {
    const { scenario: s, ids } = syntheticHousehold();
    expect(propose(s, "employment.gross_pay", { amount: 700, basis: "net" }, ids.job2)).toEqual({ ok: false, code: "GROSS_REQUIRED", needsClarification: true });
    expect(propose(s, "employment.gross_pay", 700, ids.job2)).toEqual({ ok: false, code: "BASIS_UNSPECIFIED", needsClarification: true });
  });
  it("zero income is a value; unknown income is not", () => {
    const { scenario: s, ids } = syntheticHousehold();
    s.set("employment.gross_pay", { amount: 0, basis: "gross" }, ids.job2);
    expect(getAnswer(s.state, at("employment.gross_pay", ids.job2)).confirmed!.value).toMatchObject({ cents: 0 });
    expect(propose(s, "employment.gross_pay", { amount: "not sure", basis: "gross" }, ids.job1)).toMatchObject({ ok: false, code: "UNKNOWN_VALUE" });
    expect(propose(s, "employment.gross_pay", { amount: -5, basis: "gross" }, ids.job1)).toMatchObject({ ok: false, code: "OUT_OF_RANGE" });
  });
  it("every two weeks is not twice a month, and 'bimonthly' is never guessed", () => {
    const { scenario: s, ids } = syntheticHousehold();
    const freq = (raw: string) => {
      const r = propose(s, "employment.pay_frequency", raw, ids.job2);
      return r.ok ? getAnswer(r.state, at("employment.pay_frequency", ids.job2)).candidate!.value : r;
    };
    expect([freq("Biweekly"), freq("every two weeks"), freq("every other week")]).toEqual(["biweekly", "biweekly", "biweekly"]);
    expect([freq("twice a month"), freq("semi-monthly")]).toEqual(["twice_monthly", "twice_monthly"]);
    expect(freq("bimonthly")).toEqual({ ok: false, code: "AMBIGUOUS_FREQUENCY", needsClarification: true });
    // Nothing is assumed when the person did not say.
    expect(getAnswer(s.state, at("employment.pay_frequency", ids.job2)).status).toBe("unanswered");
  });
  it("yearly income applies only when income varies", () => {
    const s = scenario(reg);
    const g = () => createEvaluator(reg, s.state).group("yearly_income");
    expect(g()).toBe("undetermined");
    s.set("income.varies_month_to_month", false);
    expect(g()).toBe("not_applicable");
    s.set("income.varies_month_to_month", true);
    expect(g()).toBe("applicable");
  });
  it("each chosen type of other income needs a record; none closes the list", () => {
    const { s, id } = person();
    s.set("income.other_types", ["ssdi", "pensions"]);
    const r = s.add("other_income", { parentId: id });
    s.setAll(r, { "other_income.type": "ssdi", "other_income.monthly_amount": 900 });
    expect(planQuestions(reg, s.state)).toContainEqual(expect.objectContaining({ kind: "add_record", groupId: "other_income", missingOptions: ["pensions"] }));
    expect(propose(s, "income.other_types", ["none", "ssdi"])).toMatchObject({ ok: false, code: "EXCLUSIVE_OPTION" });
    s.set("income.other_types", ["none"]);
    expect(createEvaluator(reg, s.state).record(r)).toBe("not_applicable");
  });
});

describe("Steps 4-5 and appendix activation", () => {
  it("Step 4 controls Appendix B; race never does; Appendix B needs the person to want coverage", () => {
    const { s, id } = person();
    s.setAll(id, { "person.wants_health_coverage": true, "person.race": ["american_indian_alaska_native"] });
    expect(section(s, "appendix_b")).toBe("undetermined");
    s.set("household.has_ai_an_member", false);
    expect(section(s, "appendix_b")).toBe("not_applicable");
    s.set("household.has_ai_an_member", true);
    expect(section(s, "appendix_b")).toBe("applicable");
    const other = s.add("household_member", { tag: "additional" });
    s.set("person.wants_health_coverage", false, other);
    expect(addRecord(reg, s.state, { groupId: "ai_an_person", parentId: other })).toMatchObject({ ok: false, code: "NOT_APPLICABLE" });
    const b = s.add("ai_an_person", { parentId: id });
    s.set("ai_an_person.received_ihs_service", true, b);
    expect(applies(s, "ai_an_person.eligible_for_ihs_service", b)).toBe("not_applicable");
    expect(applies(s.set("ai_an_person.received_ihs_service", false, b), "ai_an_person.eligible_for_ihs_service", b)).toBe("applicable");
    expect(applies(s.set("ai_an_person.is_tribe_member", true, b), "ai_an_person.tribe_name", b)).toBe("applicable");
  });
  it("Step 5 Q1 opens coverage records; details depend on the type", () => {
    const { s, id } = person();
    expect(createEvaluator(reg, s.state).group("current_coverage")).toBe("undetermined");
    s.set("coverage.anyone_enrolled", true);
    const c = s.add("current_coverage");
    s.set("current_coverage.covered_people", [id], c).set("current_coverage.type", "medicaid", c);
    const details = ["insurance_name", "policy_number", "is_cobra", "is_retiree_plan", "is_limited_benefit", "other_type"].map((x) => `current_coverage.${x}`);
    const on = () => details.filter((x) => applies(s, x, c) === "applicable").map((x) => x.split(".")[1]);
    expect(on()).toEqual([]);
    s.set("current_coverage.type", "employer", c);
    expect(on()).toEqual(["insurance_name", "policy_number", "is_cobra", "is_retiree_plan"]);
    s.set("current_coverage.type", "other", c);
    expect(on()).toEqual(["insurance_name", "policy_number", "is_limited_benefit", "other_type"]);
  });
  it("Step 5 Q2 controls Appendix A; only the employer answers Q4-14; Q13 No skips Q14", () => {
    const s = scenario(reg);
    expect(section(s, "appendix_a")).toBe("undetermined");
    expect(section(s.set("coverage.job_coverage_offered", false), "appendix_a")).toBe("not_applicable");
    s.set("coverage.job_coverage_offered", true);
    const job = s.add("employer_coverage");
    const q14 = ["employer_coverage.lowest_premium", "employer_coverage.premium_frequency"];
    expect(proposeAnswer(reg, s.state, at("employer_coverage.meets_minimum_value", job), true, { provenance: { source: "user_statement" } })).toMatchObject({ ok: false, code: "EXTERNAL_PARTY_REQUIRED" });
    expect(q14.map((f) => applies(s, f, job))).toEqual(["undetermined", "undetermined"]);
    s.set("employer_coverage.meets_minimum_value", false, job);
    expect(q14.map((f) => applies(s, f, job))).toEqual(["not_applicable", "not_applicable"]);
    s.set("employer_coverage.meets_minimum_value", true, job);
    expect(q14.map((f) => applies(s, f, job))).toEqual(["applicable", "applicable"]);
    const row = s.add("employer_coverage_person", { parentId: job });
    expect(applies(s.set("employer_coverage_person.is_eligible", false, row), "employer_coverage_person.enrollment_date", row)).toBe("not_applicable");
  });
  it.each(["person.daily_activity_limitation", "person.requests_in_home_or_nursing_care"])("%s = yes for any applicant activates Appendix E, and a correction deactivates it", (f) => {
    const { scenario: s, ids } = syntheticHousehold();
    expect(section(s, "appendix_e")).toBe("not_applicable");
    s.set(f, true, ids.lucia);
    expect(section(s, "appendix_e")).toBe("applicable");
    s.set(f, false, ids.lucia);
    expect(section(s, "appendix_e")).toBe("not_applicable");
  });
  it("Appendix C opens only when a representative is named or answering", () => {
    const s = scenario(reg).set("parties.respondent_role", "helper");
    expect(section(s, "appendix_c")).toBe("undetermined");
    expect(section(s.set("parties.wants_authorized_representative", false), "appendix_c")).toBe("not_applicable");
    expect(section(s.set("parties.respondent_role", "authorized_representative"), "appendix_c")).toBe("applicable");
    expect(propose(s, "representative.name", "Anyone")).toMatchObject({ ok: false, code: "MANUAL_ONLY" });
  });
  it("Appendix E supports several accounts, vehicles and properties per person", () => {
    const { scenario: s, ids } = syntheticHousehold();
    s.set("application.health_programs", ["long_term_care"]);
    for (const g of ["resource", "real_property", "vehicle", "abd_expense"]) expect(new Set([s.add(g, { parentId: ids.maria }), s.add(g, { parentId: ids.maria }), s.add(g, { parentId: ids.daniel })]).size).toBe(3);
  });
});

describe("synthetic household end to end", () => {
  it("asks the next question about the right person, in form order", () => {
    const { scenario: s, ids } = syntheticHousehold();
    const plan = planQuestions(reg, s.state);
    const order = ohioMedicaidForm.sections.map((x) => x.id);
    const seen = plan.map((i) => order.indexOf(i.section));
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    // Daniel is not applying: none of the coverage questions is planned for him.
    expect(plan.some((i) => "address" in i && i.address.recordId === ids.daniel && i.address.fieldId === "person.is_pregnant")).toBe(false);
    expect(plan.find((i) => "address" in i && i.address.recordId === ids.lucia && i.address.fieldId === "person.is_pregnant")).toMatchObject({ text: "Is Lucia pregnant?" });
    expect(plan.find((i) => "address" in i && i.address.recordId === ids.job2)).toMatchObject({ address: at("employment.pay_frequency", ids.job2), text: "How often are you paid?" });
  });
  it("the first question is about who is taking part", () => {
    expect(nextQuestion(reg, createFormState(reg))).toMatchObject({ section: "setup", address: at("parties.respondent_role") });
  });
  it("progress excludes inactive questions and names the sections it does not cover", () => {
    const { scenario: s, ids } = syntheticHousehold();
    const p = calculateProgress(reg, s.state);
    const step2 = p.sections.find((x) => x.sectionId === "step_2")!;
    // Daniel files taxes, so a and b are still open; nothing behind his coverage answer is.
    expect(step2.missing.filter((a) => a.recordId === ids.daniel).map((a) => a.fieldId)).toEqual(["person.files_jointly", "person.claims_dependents"]);
    expect(p.sections.find((x) => x.sectionId === "appendix_b")!.applicability).toBe("undetermined");
    expect(p.unsupportedSections.map((x) => x.sectionId)).toEqual(expect.arrayContaining(["step_6", "appendix_a", "appendix_b"]));
    expect(p.unsupportedSections.map((x) => x.sectionId)).not.toContain("appendix_e");
    expect(p.complete).toBe(false);
  });
  it("an optional answer can be declined and a required one deferred, without becoming values", () => {
    const { scenario: s, ids } = syntheticHousehold();
    const r1 = setAside(reg, s.state, at("person.race", ids.maria), "declined");
    const r2 = r1.ok ? setAside(reg, r1.state, at("employment.pay_frequency", ids.job2), "deferred") : r1;
    if (!r2.ok) throw new Error(r2.code);
    expect(getAnswer(r2.state, at("person.race", ids.maria))).toMatchObject({ status: "declined", confirmed: null });
    expect(calculateProgress(reg, r2.state).sections.find((x) => x.sectionId === "step_3")!.deferred).toEqual([at("employment.pay_frequency", ids.job2)]);
  });
});

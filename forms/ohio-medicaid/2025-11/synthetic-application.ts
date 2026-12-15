import { addRecord, confirmAnswer, createFormState, type FormRegistry, type FormState, getAnswer, proposeAnswer, setCollection } from "../../../src/core/form-engine";
import { ohioMedicaidRegistry } from "./index";

/** Fixed date for reproducible examples. */
export const SYNTHETIC_AS_OF = "2026-12-15";

/** Small mutable wrapper for fixtures and tests. Every step goes through the real engine and throws if refused. */
export function scenario(registry: FormRegistry, start: FormState = createFormState(registry)) {
  let state = start;
  const self = {
    get state() {
      return state;
    },
    add(groupId: string, opts: { parentId?: string; tag?: string } = {}): string {
      const r = addRecord(registry, state, { groupId, ...opts });
      if (!r.ok) throw new Error(`add ${groupId}: ${r.code}`);
      state = r.state;
      return r.recordId;
    },
    propose(fieldId: string, raw: unknown, recordId: string | null = null) {
      const r = proposeAnswer(registry, state, { fieldId, recordId }, raw, { provenance: { source: "developer_test" }, asOf: SYNTHETIC_AS_OF });
      if (!r.ok) throw new Error(`propose ${recordId ?? ""}/${fieldId}: ${r.code}`);
      state = r.state;
      return self;
    },
    confirm(fieldId: string, recordId: string | null = null) {
      const at = { fieldId, recordId };
      const r = confirmAnswer(registry, state, at, getAnswer(state, at).candidate?.candidateId ?? "", { asOf: SYNTHETIC_AS_OF });
      if (!r.ok) throw new Error(`confirm ${recordId ?? ""}/${fieldId}: ${r.code}`);
      state = r.state;
      return self;
    },
    /** Propose and confirm. */
    set(fieldId: string, raw: unknown, recordId: string | null = null) {
      return self.propose(fieldId, raw, recordId).confirm(fieldId, recordId);
    },
    setAll(recordId: string | null, values: Record<string, unknown>) {
      for (const [f, v] of Object.entries(values)) self.set(f, v, recordId);
      return self;
    },
    close(groupId: string) {
      const r = setCollection(registry, state, groupId, "complete");
      if (!r.ok) throw new Error(`close ${groupId}: ${r.code}`);
      state = r.state;
      return self;
    },
  };
  return self;
}

/**
 * SYNTHETIC: invented people. Three household members with several income
 * sources: Maria has two jobs, Daniel is self-employed and not applying, Lucia
 * is a child applying for coverage. Deliberately unfinished.
 */
export function syntheticHousehold() {
  const s = scenario(ohioMedicaidRegistry);
  s.setAll(null, { "parties.respondent_role": "contact_person", "parties.contact_is_person_1": true, "parties.wants_authorized_representative": false });
  s.setAll(null, {
    "applicant.first_name": "Maria", "applicant.last_name": "Example", "applicant.is_homeless": false,
    "applicant.home_address": { line1: "100 Sample Street", unit: "2B", city: "Columbus", state: "Ohio", zip: "43004", county: "Franklin" },
    "applicant.mailing_address_differs": false, "applicant.phone": "(614) 555-0100", "applicant.wants_email": false, "application.health_programs": ["families"],
  });
  const maria = s.add("household_member", { tag: "person_1" });
  s.setAll(maria, {
    "person.first_name": "Maria", "person.last_name": "Example", "person.date_of_birth": "03/14/1988", "person.sex": "female",
    "person.plans_to_file_taxes": true, "person.files_jointly": true, "person.joint_spouse_name": "Daniel Example", "person.claims_dependents": true, "person.dependent_names": "Lucia Example",
    "person.claimed_as_dependent": false, "person.is_married": true, "person.wants_health_coverage": true,
    "person.daily_activity_limitation": false, "person.requests_in_home_or_nursing_care": false,
  });
  const daniel = s.add("household_member", { tag: "additional" });
  s.setAll(daniel, {
    "person.first_name": "Daniel", "person.last_name": "Example", "person.relationship_to_person_1": "Husband", "person.date_of_birth": "1986-07-02", "person.sex": "male",
    "person.lives_with_person_1": true, "person.plans_to_file_taxes": true, "person.claimed_as_dependent": false, "person.is_married": true, "person.wants_health_coverage": false,
  });
  const lucia = s.add("household_member", { tag: "additional" });
  s.setAll(lucia, {
    "person.first_name": "Lucia", "person.last_name": "Example", "person.relationship_to_person_1": "Daughter", "person.date_of_birth": "2016-11-20", "person.sex": "female",
    "person.lives_with_person_1": true, "person.plans_to_file_taxes": false, "person.claimed_as_dependent": true, "person.tax_filer_name": "Maria Example", "person.tax_filer_relationship": "Mother",
    "person.is_married": false, "person.wants_health_coverage": true, "person.daily_activity_limitation": false, "person.requests_in_home_or_nursing_care": false,
  });
  s.close("household_member");
  s.set("income.employment_statuses", ["employed", "self_employed"]);
  const address = { line1: "1 Test Plaza", city: "Columbus", state: "OH", zip: "43004" };
  const job1 = s.add("employment", { parentId: maria });
  s.setAll(job1, { "employment.employer_name": "Sample Bakery", "employment.employer_address": address, "employment.gross_pay": { amount: "850.00", basis: "gross" }, "employment.pay_frequency": "every two weeks" });
  const job2 = s.add("employment", { parentId: maria });
  s.setAll(job2, { "employment.employer_name": "Example Library", "employment.employer_address": address, "employment.gross_pay": { amount: 300, basis: "gross" } });
  const work = s.add("self_employment", { parentId: daniel });
  s.setAll(work, { "self_employment.work_type": "Lawn care", "self_employment.gross_income": { amount: "1,200", basis: "gross" }, "self_employment.pay_frequency": "monthly" });
  return { scenario: s, ids: { maria, daniel, lucia, job1, job2, work } };
}

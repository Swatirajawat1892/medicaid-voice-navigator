import { ohioMedicaidRegistry as reg } from "@forms/ohio-medicaid/2025-11";
import { scenario } from "@forms/ohio-medicaid/2025-11/synthetic-application";

/** SYNTHETIC. Invented answers that open every branch, so all implemented questions apply to somebody. */
export function everyBranchOpen() {
  const s = scenario(reg);
  s.setAll(null, { "parties.respondent_role": "contact_person", "parties.contact_is_person_1": true, "applicant.mailing_address_differs": true, "applicant.wants_email": true });
  const one = s.add("household_member", { tag: "person_1" });
  const two = s.add("household_member", { tag: "additional" });
  for (const id of [one, two]) {
    s.setAll(id, {
      "person.plans_to_file_taxes": true, "person.files_jointly": true, "person.claims_dependents": true, "person.claimed_as_dependent": true, "person.wants_health_coverage": true, "person.in_school": true,
      "person.foster_care_at_18": true, "person.is_incarcerated": true, "person.benefits_in_other_state": true, "person.hispanic_or_latino": ["other"], "person.race": ["other"],
    });
  }
  s.setAll(one, { "person.is_pregnant": true, "person.is_us_citizen_or_national": true });
  s.setAll(two, { "person.is_pregnant": false, "person.recently_pregnant": true, "person.is_us_citizen_or_national": false, "person.has_eligible_immigration_status": true, "person.lives_with_person_1": false });
  s.setAll(null, { "income.employment_statuses": ["employed", "self_employed"], "income.anyone_left_job": true, "income.other_types": ["other"], "income.varies_month_to_month": true, "expenses.types": ["other"], "coverage.anyone_enrolled": true });
  s.set("employment.pay_frequency", "other", s.add("employment", { parentId: one }));
  s.set("self_employment.pay_frequency", "other", s.add("self_employment", { parentId: one }));
  s.set("other_income.type", "other", s.add("other_income", { parentId: one }));
  s.add("yearly_income", { parentId: one });
  const expense = s.add("expense", { parentId: one });
  s.set("expense.type", "other", expense).set("expense.frequency", "other", expense);
  for (const type of ["employer", "other"]) s.set("current_coverage.type", type, s.add("current_coverage"));
  return s;
}

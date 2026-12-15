import { and, anyRecord, contains, containsAny, countAtLeast, eq, or, recordTag, type Rule } from "../../../src/core/form-engine/rule-types";

/**
 * Rules shared by fields, groups and sections, each quoting the printed
 * instruction it implements. Page numbers are ODM 07216 (Rev. 11/2025). These
 * decide which questions apply, never who is eligible.
 */

export const HOUSEHOLD = "household_member";
export const isPerson1 = recordTag(HOUSEHOLD, "person_1");
export const isAdditionalPerson = recordTag(HOUSEHOLD, "additional");

/** Wording only. "You" is used when the person answering is the contact, and for Person 1 when the contact is also Person 1. */
export const contactIsAnswering = eq("parties.respondent_role", "contact_person");
export const person1IsAnswering = and(contactIsAnswering, eq("parties.contact_is_person_1", true));

/** p6 Q6 / p8 Q7 / p23 Q7: "Yes. Please answer questions a-c. No. Skip to question c." Only a and b are skipped. */
export const filesTaxes = eq("person.plans_to_file_taxes", true);

/** p6 Q8 "Answer questions 9-23" / p8 and p23 Q9 "Answer questions 10-24". "No. Skip to the income questions in STEP 3": income still applies. */
export const wantsCoverage = eq("person.wants_health_coverage", true);
export const withCoverage = (rule: Rule): Rule => and(wantsCoverage, rule);

/** p5 Q19: these programs are printed with "(Also complete APPENDIX E)". */
export const APPENDIX_E_PROGRAMS = ["aged_blind_disabled", "long_term_care", "medicare_premium_assistance"];

/**
 * p5 Q19, p7 Q10-11, p8 and p23 Q11-12: "Please also complete APPENDIX E."
 * Being aged, blind or disabled is never inferred from age or other answers.
 */
export const appendixEApplies = or(
  containsAny("application.health_programs", APPENDIX_E_PROGRAMS),
  anyRecord(HOUSEHOLD, or(eq("person.daily_activity_limitation", true), eq("person.requests_in_home_or_nursing_care", true))),
);

/** p11 Step 4: "Yes. Please also complete APPENDIX B. No. Skip to STEP 5." Race answers never trigger it. */
export const appendixBApplies = eq("household.has_ai_an_member", true);

/** p11 Step 5 Q2: "Yes. You will also need to complete and include APPENDIX A. No. Continue to STEP 6." */
export const appendixAApplies = eq("coverage.job_coverage_offered", true);

/** p1 and p13: needed when an authorized representative is appointed or signs. The form has no question for this. */
export const appendixCApplies = or(eq("parties.wants_authorized_representative", true), eq("parties.respondent_role", "authorized_representative"));

/** p6: "If you have more than two people in your family, you will need to make a copy of the pages". Appendix D prints the additional-person pages. */
export const appendixDApplies = countAtLeast(HOUSEHOLD, 3);

/** p10 Step 3: "Employed … Start at question 1." / "Self-Employed. Skip to question 3." / "Not Employed. Skip to question 4." */
export const anyoneEmployed = contains("income.employment_statuses", "employed");
export const anyoneSelfEmployed = contains("income.employment_statuses", "self_employed");

/** p11 Step 3 Q5: "Complete only if anyone in the household's income changes from month to month." */
export const incomeVaries = eq("income.varies_month_to_month", true);

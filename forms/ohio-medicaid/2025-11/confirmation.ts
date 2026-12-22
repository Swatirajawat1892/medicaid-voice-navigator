/**
 * How spoken answers of this form are confirmed. Plain data; the meaning is in
 * src/core/voice/policy.ts. Every answer is still
 * confirmed by the person; this only decides which ones may be read back
 * together. Everything not listed is confirmed at once, on its own.
 *
 * Only answers that belong together, concern one person or entry and open no
 * other question are grouped. The one exception is a pay frequency of
 * "Other": it is the last of its group, so the group is confirmed before its
 * follow-up question comes.
 */
const name = (prefix: string) => ({
  id: `${prefix}_name`,
  items: [
    { field: `${prefix}.first_name`, label: "first name", words: ["first name", "first"] },
    { field: `${prefix}.middle_name`, label: "middle name", words: ["middle name", "middle"] },
    { field: `${prefix}.last_name`, label: "last name", words: ["last name", "last", "surname", "family name"] },
  ],
});
const PAY = ["pay", "amount", "salary", "wage", "income", "money", "dollars"];
const OFTEN = ["how often", "frequency", "often", "weekly", "monthly", "schedule"];

/**
 * Yes/no questions that are always read back and confirmed, also with streamlined
 * yes/no (VOICE_YES_NO=answer): who is who, authorizations, citizenship and
 * immigration attestations, whether a person wants coverage at all, and sensitive
 * health or legal answers.
 */
export const READ_BACK_ALWAYS: readonly string[] = [
  "parties.contact_is_person_1", "parties.wants_authorized_representative",
  "person.wants_health_coverage",
  "person.is_us_citizen_or_national", "person.is_naturalized_citizen", "person.has_eligible_immigration_status", "person.in_us_since_1996",
  "person.is_incarcerated", "person.is_pregnant", "person.recently_pregnant", "person.daily_activity_limitation", "abd_person.is_blind",
];

export const confirmationPlan = {
  policies: {},
  batches: [
    name("applicant"),
    name("person"),
    { id: "job_pay", items: [{ field: "employment.gross_pay", label: "pay of", words: PAY }, { field: "employment.pay_frequency", label: "paid", words: OFTEN }] },
    { id: "self_employment_pay", items: [{ field: "self_employment.gross_income", label: "income of", words: PAY }, { field: "self_employment.pay_frequency", label: "paid", words: OFTEN }] },
    { id: "expense", items: [{ field: "expense.amount", label: "an amount of", words: ["amount", "cost", "money", "dollars"] }, { field: "expense.frequency", label: "paid", words: OFTEN }] },
  ],
};

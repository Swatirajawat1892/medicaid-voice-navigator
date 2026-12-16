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

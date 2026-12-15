import { eq, or } from "../../../../src/core/form-engine/rule-types";
import type { FieldDef, FieldOption } from "../../../../src/core/form-engine/types";
import { field, FREE_FREQUENCY, printed, src, STEP3_PAY_FREQUENCY, unprinted } from "../define";
import { HOUSEHOLD, anyoneEmployed } from "../rules";

const S = { section: "step_3" } as const;

export const OTHER_INCOME_TYPES: FieldOption[] = [
  { value: "none", label: "None", printedOnForm: true, exclusive: true },
  ...printed(
    ["ssdi", "Social Security Disability (SSDI)"], ["ss_retirement", "Social Security Retirement"], ["ss_survivors", "Social Security Survivors"], ["unemployment", "Unemployment Compensation"],
    ["pensions", "Pensions"], ["spousal_support", "Spousal Support"], ["railroad_retirement", "Railroad Retirement"], ["contributions", "Contributions from Others"], ["investments", "Investments"],
    ["scholarships_grants", "Scholarships/Grants"], ["capital_gains", "Capital Gains"], ["gross_farming", "Gross Farming"], ["gross_rental", "Gross Rental"], ["royalties", "Royalties"], ["other", "Other"],
  ),
];
export const EXPENSE_TYPES: FieldOption[] = [
  { value: "none", label: "No expenses to list", printedOnForm: false, exclusive: true },
  ...printed(["dependent_care", "Dependent Care"], ["support", "Support Expenses"]),
  ...unprinted(["self_employment", "Self-employment expenses"]),
  ...printed(["other", "Other"]),
];
const withoutNone = (o: FieldOption[]) => o.filter((x) => x.value !== "none");

/** Step 3. People are linked by record; amounts and frequencies are never assumed. */
export const incomeFields: FieldDef[] = [
  field({
    ...S, id: "income.employment_statuses", type: "multi_select", ask: "Is anyone in the household employed, self-employed, or not employed? Choose all that apply.",
    options: printed(["employed", "Employed"], ["self_employed", "Self-Employed"], ["not_employed", "Not Employed"]),
    sources: src([10, "Step 3", "If anyone in the household is currently employed, tell us about the income."]),
    notes: ["REVIEW: three independent checkboxes for the whole household, with no printed rule on combining them. Any combination is accepted."],
    issues: [["household_employment_status", "The form has one set of employment boxes for the whole household and does not say what to check when people differ."]],
  }),

  field({ ...S, group: "employment", id: "employment.employer_name", type: "text", check: { maxLength: 120 }, ask: "What is the name of {name}'s employer?", self: "What is the name of your employer?", sources: src([10, "Step 3 Q1", "Employer Name and Address"]) }),
  field({ ...S, group: "employment", id: "employment.employer_address", type: "address", ask: "What is that employer's address?", sources: src([10, "Step 3 Q1", "Employer Name and Address"]) }),
  field({ ...S, group: "employment", id: "employment.gross_pay", type: "money", check: { min: 0, moneyBasis: "gross" }, ask: "How much does {name} earn per pay period, before taxes?", self: "How much do you earn per pay period, before taxes?", help: "Gross means before taxes and deductions. Take-home pay is not the same.", sources: src([10, "Step 3 Q1", "Gross Income (Before Taxes) per Pay Period"]) }),
  field({ ...S, group: "employment", id: "employment.pay_frequency", type: "enum", options: STEP3_PAY_FREQUENCY, ask: "How often is {name} paid?", self: "How often are you paid?", help: "Every two weeks and twice a month are different.", sources: src([10, "Step 3 Q1", "How Often? (weekly, biweekly, monthly)"]), notes: ["The form prints weekly, biweekly, monthly as examples beside a free-text box; twice a month, yearly and other are engine additions."] }),
  field({ ...S, group: "employment", id: "employment.pay_frequency_other", type: "text", check: { maxLength: 60 }, when: eq("employment.pay_frequency", "other"), ask: "Please describe how often.", sources: src([10, "Step 3 Q1", "How Often? (weekly, biweekly, monthly)"]) }),

  field({ ...S, id: "income.anyone_left_job", type: "boolean", when: anyoneEmployed, ask: "Did anyone in the household leave a job in the past 90 days?", sources: src([10, "Step 3 Q2", "Did anyone in the household leave a job in the past 90 days?"]), notes: ["REVIEW: 'Self-Employed: skip to question 3' and 'Not Employed: skip to question 4' both skip this question, although it seems most relevant to people who just stopped working. The printed skip is followed literally."], issues: [["left_job_skip", "As printed, households that are self-employed or not employed skip this question, although it may matter most to them."]] }),
  field({ ...S, id: "income.people_who_left_job", type: "record_refs", check: { refGroup: HOUSEHOLD }, when: eq("income.anyone_left_job", true), ask: "Who left a job?", sources: src([10, "Step 3 Q2", "If yes, list individual(s)"]) }),

  field({ ...S, group: "self_employment", id: "self_employment.work_type", type: "text", check: { maxLength: 120 }, ask: "What type of self-employed work does {name} do?", self: "What type of self-employed work do you do?", sources: src([10, "Step 3 Q3", "Type of Work"]) }),
  field({ ...S, group: "self_employment", id: "self_employment.gross_income", type: "money", check: { min: 0, moneyBasis: "gross" }, ask: "How much does {name} make per pay period from that work, before taxes?", self: "How much do you make per pay period from that work, before taxes?", help: "Self-employment expenses are listed separately, under expenses.", sources: src([10, "Step 3 Q3", "Gross Income (Before Taxes) per Pay Period"]) }),
  field({ ...S, group: "self_employment", id: "self_employment.pay_frequency", type: "enum", options: STEP3_PAY_FREQUENCY, ask: "How often is that?", sources: src([10, "Step 3 Q3", "How Often? (weekly, biweekly, monthly)"]) }),
  field({ ...S, group: "self_employment", id: "self_employment.pay_frequency_other", type: "text", check: { maxLength: 60 }, when: eq("self_employment.pay_frequency", "other"), ask: "Please describe how often.", sources: src([10, "Step 3 Q3", "How Often? (weekly, biweekly, monthly)"]) }),

  field({ ...S, id: "income.other_types", type: "multi_select", options: OTHER_INCOME_TYPES, ask: "Does anyone receive any other income this month, such as Social Security, unemployment or a pension? Choose all that apply, or none.", sources: src([10, "Step 3 Q4", "Check all that apply. List the monthly amount and who receives the income."]), notes: ["Each printed row has Y and N boxes. Types not chosen are not stored as explicit No answers."] }),
  field({ ...S, group: "other_income", id: "other_income.type", type: "enum", options: withoutNone(OTHER_INCOME_TYPES), ask: "What type of income does {name} receive?", self: "What type of income do you receive?", sources: src([10, "Step 3 Q4", "Type"]) }),
  field({ ...S, group: "other_income", id: "other_income.other_type", type: "text", check: { maxLength: 60 }, when: eq("other_income.type", "other"), ask: "What kind of income is it?", sources: src([10, "Step 3 Q4", "Other – Type"]) }),
  field({ ...S, group: "other_income", id: "other_income.monthly_amount", type: "money", check: { min: 0 }, ask: "How much is it per month?", sources: src([10, "Step 3 Q4", "Amount"]) }),

  field({ ...S, id: "income.varies_month_to_month", type: "boolean", origin: "instruction_gate", ask: "Does anyone in the household have income that changes from month to month?", sources: src([11, "Step 3 Q5", "Complete only if anyone in the household’s income changes from month to month."]) }),
  field({ ...S, group: "yearly_income", id: "yearly_income.this_year", type: "money", check: { min: 0 }, ask: "What is {name}'s total expected income this year?", self: "What is your total expected income this year?", sources: src([11, "Step 3 Q5", "Total Income This Year"]) }),
  field({ ...S, group: "yearly_income", id: "yearly_income.next_year", type: "money", check: { min: 0 }, ask: "What is {name}'s total expected income next year?", self: "What is your total expected income next year?", sources: src([11, "Step 3 Q5", "Total Income Next Year"]) }),

  field({ ...S, id: "expenses.types", type: "multi_select", options: EXPENSE_TYPES, ask: "Does anyone pay for dependent care, child or spousal support, self-employment costs, or other expenses? Choose all that apply, or none.", sources: src([11, "Step 3 Q6", "Complete if you have expenses that you incur. List all that apply."]), notes: ["Self-employment expenses are requested by the printed note but have no row of their own; on paper they use an 'Other' row."] }),
  field({ ...S, group: "expense", id: "expense.type", type: "enum", options: withoutNone(EXPENSE_TYPES), ask: "What type of expense is it?", sources: src([11, "Step 3 Q6", "Type"]) }),
  field({ ...S, group: "expense", id: "expense.other_type", type: "text", check: { maxLength: 60 }, when: or(eq("expense.type", "other"), eq("expense.type", "self_employment")), ask: "What is the expense for?", sources: src([11, "Step 3 Q6", "Other – Type"]) }),
  field({ ...S, group: "expense", id: "expense.amount", type: "money", check: { min: 0 }, ask: "How much is it each time?", sources: src([11, "Step 3 Q6", "Amount"]) }),
  field({ ...S, group: "expense", id: "expense.frequency", type: "enum", options: FREE_FREQUENCY, ask: "How often must it be paid?", sources: src([11, "Step 3 Q6", "How Often?"]), notes: ["No frequencies are printed for expenses."] }),
  field({ ...S, group: "expense", id: "expense.frequency_other", type: "text", check: { maxLength: 60 }, when: eq("expense.frequency", "other"), ask: "Please describe how often.", sources: src([11, "Step 3 Q6", "How Often?"]) }),
];


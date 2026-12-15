import { always, containsAny, eq } from "../../../src/core/form-engine/rule-types";
import type { GroupDef } from "../../../src/core/form-engine/types";
import { src } from "./define";
import { EXPENSE_TYPES, OTHER_INCOME_TYPES } from "./fields/income";
import { anyoneEmployed, anyoneSelfEmployed, HOUSEHOLD, incomeVaries, wantsCoverage } from "./rules";

const person = { parent: HOUSEHOLD } as const;
const later = { minRecords: 0, implementation: "defined_only" } as const;

/** physicalCapacity is the number of printed rows; the engine accepts more. */
export const groups: GroupDef[] = [
  {
    id: HOUSEHOLD, section: "step_2", label: "Household members", itemLabel: "a household member", applicability: always, minRecords: 1,
    tags: ["person_1", "additional"], uniqueTags: ["person_1"], requiredTags: ["person_1"], physicalCapacity: 3, idPrefix: "hm", implementation: "implemented",
    morePrompt: "Is there anyone else who needs to be included on this application?",
    sources: src([6, "Step 2", "Complete Step 2 for each person in your family"], [23, "Appendix D", "Complete APPENDIX D for your spouse/partner and children who live with you"]),
  },
  {
    id: "employment", section: "step_3", ...person, label: "Current employment", itemLabel: "a current job", applicability: anyoneEmployed, minRecords: 1,
    physicalCapacity: 4, idPrefix: "job", implementation: "implemented", morePrompt: "Does anyone in the household have another job?",
    sources: src([10, "Step 3 Q1", "CURRENT EMPLOYMENT"]),
  },
  {
    id: "self_employment", section: "step_3", ...person, label: "Self-employment", itemLabel: "a self-employment activity", applicability: anyoneSelfEmployed, minRecords: 1,
    physicalCapacity: 4, idPrefix: "self", implementation: "implemented", morePrompt: "Is anyone self-employed in any other work?",
    sources: src([10, "Step 3 Q3", "SELF-EMPLOYMENT"]),
  },
  {
    id: "other_income", section: "step_3", ...person, label: "Other income this month", itemLabel: "a source of other income",
    applicability: containsAny("income.other_types", OTHER_INCOME_TYPES.filter((o) => o.value !== "none").map((o) => o.value)), minRecords: 1,
    coversSelection: { field: "income.other_types", recordField: "other_income.type", ignore: ["none"] },
    physicalCapacity: 16, idPrefix: "oinc", implementation: "implemented", morePrompt: "Is there any other income this month for anyone in the household?",
    sources: src([10, "Step 3 Q4", "OTHER INCOME THIS MONTH"]),
  },
  {
    id: "yearly_income", section: "step_3", ...person, label: "Yearly income", itemLabel: "a person whose income changes from month to month", applicability: incomeVaries, minRecords: 1,
    physicalCapacity: 3, idPrefix: "yinc", implementation: "implemented", morePrompt: "Does anyone else's income change from month to month?",
    sources: src([11, "Step 3 Q5", "YEARLY INCOME"]),
  },
  {
    id: "expense", section: "step_3", ...person, label: "Expenses", itemLabel: "an expense",
    applicability: containsAny("expenses.types", EXPENSE_TYPES.filter((o) => o.value !== "none").map((o) => o.value)), minRecords: 1,
    coversSelection: { field: "expenses.types", recordField: "expense.type", ignore: ["none"] },
    physicalCapacity: 5, idPrefix: "exp", implementation: "implemented", morePrompt: "Are there any other expenses to list?",
    sources: src([11, "Step 3 Q6", "EXPENSES"]),
  },
  {
    id: "current_coverage", section: "step_5", label: "Current health coverage", itemLabel: "a type of current coverage", applicability: eq("coverage.anyone_enrolled", true), minRecords: 1,
    physicalCapacity: 7, idPrefix: "cov", implementation: "implemented", morePrompt: "Does anyone have any other type of health coverage now?",
    sources: src([11, "Step 5 Q1", "Type of Coverage"]),
  },
  {
    id: "employer_coverage", section: "appendix_a", ...later, label: "Jobs that offer coverage", itemLabel: "a job that offers coverage", applicability: always,
    physicalCapacity: 1, idPrefix: "ecov", morePrompt: "Is there another job that offers health coverage?",
    sources: src([17, "Appendix A", "Attach a copy of this page for each job that offers coverage."]),
  },
  {
    id: "employer_coverage_person", section: "appendix_a", ...later, parent: "employer_coverage", label: "People in the employee's household", itemLabel: "a person in the employee's household", applicability: always,
    physicalCapacity: 4, idPrefix: "ecp", morePrompt: "Is there anyone else in the employee's household?",
    sources: src([17, "Appendix A Q3", "List the first and last names of each person in the employee’s household"]),
  },
  {
    // p19: "Complete this appendix if you or a family member are American Indian or Alaska Native and are applying for coverage."
    id: "ai_an_person", section: "appendix_b", ...later, ...person, label: "AI/AN family members", itemLabel: "an AI/AN family member", applicability: always, recordApplicability: wantsCoverage,
    physicalCapacity: 2, idPrefix: "aian", morePrompt: "Is there another American Indian or Alaska Native family member applying for coverage?",
    sources: src([19, "Appendix B", "Tell us about your American Indian or Alaska Native family member(s)."]),
  },
  {
    id: "abd_person", section: "appendix_e", ...later, ...person, label: "People applying (Appendix E)", itemLabel: "a person applying under Appendix E", applicability: always, deliberateSelection: true,
    physicalCapacity: 2, idPrefix: "abd", morePrompt: "Is anyone else applying for Medicaid for the Aged, Blind, or Disabled?",
    sources: src([25, "Appendix E Q1-5", "Tell us about who is applying."]),
  },
  {
    id: "abd_income", section: "appendix_e", ...later, ...person, label: "Additional income this month", itemLabel: "an additional income", applicability: always,
    physicalCapacity: 6, idPrefix: "ainc", morePrompt: "Is there any other additional income?",
    sources: src([25, "Appendix E Q6", "Additional income this month"]),
  },
  {
    id: "resource", section: "appendix_e", ...later, ...person, label: "Resources, accounts and policies", itemLabel: "a resource, account or policy", applicability: always,
    physicalCapacity: 29, idPrefix: "res", morePrompt: "Are there any other accounts, policies or resources?",
    sources: src([26, "Appendix E Q7", "Tell us about the resources that belong to household members."], [26, "Appendix E Q8", "Tell us about any additional accounts or policies."]),
  },
  {
    id: "real_property", section: "appendix_e", ...later, ...person, label: "Real property", itemLabel: "a piece of real property", applicability: always,
    physicalCapacity: 8, idPrefix: "prop", morePrompt: "Does anyone own any other real property?",
    sources: src([26, "Appendix E Q9", "Tell us about real property that belongs to anyone in the household."]),
  },
  {
    id: "personal_property", section: "appendix_e", ...later, ...person, label: "Personal property", itemLabel: "an item of personal property", applicability: always,
    physicalCapacity: 5, idPrefix: "pprop", morePrompt: "Is there any other personal property to list?",
    sources: src([27, "Appendix E Q10", "Tell us about personal property that belongs to anyone in the household."]),
  },
  {
    id: "vehicle", section: "appendix_e", ...later, ...person, label: "Motor vehicles", itemLabel: "a motor vehicle", applicability: always,
    physicalCapacity: 5, idPrefix: "veh", morePrompt: "Are there any other motor vehicles?",
    sources: src([27, "Appendix E Q11", "Tell us about any motor vehicles that belong to anyone in the household."]),
  },
  {
    id: "resource_transfer", section: "appendix_e", ...later, ...person, label: "Resources sold, traded or given away", itemLabel: "a resource sold, traded or given away", applicability: always,
    physicalCapacity: 6, idPrefix: "xfer", morePrompt: "Was anything else sold, traded or given away in the last 5 years?",
    sources: src([27, "Appendix E Q12", "Tell us about all resources listed in questions 7 through 11 that were sold, traded, or given away in the last 5 years."]),
  },
  {
    id: "abd_expense", section: "appendix_e", ...later, ...person, label: "Additional monthly expenses", itemLabel: "an additional monthly expense", applicability: always,
    physicalCapacity: 7, idPrefix: "aexp", morePrompt: "Are there any other monthly expenses?",
    sources: src([27, "Appendix E Q13", "Tell us about any additional expenses (not listed in Step 3) that you pay each month."]),
  },
];

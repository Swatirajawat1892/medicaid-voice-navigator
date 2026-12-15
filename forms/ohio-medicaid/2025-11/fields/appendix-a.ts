import { eq } from "../../../../src/core/form-engine/rule-types";
import type { FieldDef } from "../../../../src/core/form-engine/types";
import { field, printed, src } from "../define";

const E = { section: "appendix_a", group: "employer_coverage", status: "defined_only" } as const;
const X = { section: "appendix_a", group: "employer_coverage", status: "external_party" } as const;
const R = { section: "appendix_a", group: "employer_coverage_person", status: "defined_only" } as const;

/** Appendix A, page 17. Questions 1-3: the employee. Questions 4-14: the employer, so the assistant never fills them in. */
export const appendixAFields: FieldDef[] = [
  field({ ...E, id: "employer_coverage.employee_name", type: "text", check: { maxLength: 120 }, ask: "What is the full name of the employee who is offered coverage?", sources: src([17, "A Q1", "Employee Name (First Name, Middle Name, Last Name)"]), notes: ["The employee may be someone who is not on the application."] }),
  field({ ...E, id: "employer_coverage.employee_ssn", type: "sensitive_id", status: "manual_only", ask: "The Social Security number is written by hand on the official form and is not collected here.", sources: src([17, "A Q2", "Employee Social Security Number (SSN)"]) }),
  field({ ...R, id: "employer_coverage_person.name", type: "text", check: { maxLength: 100 }, ask: "What is this person's first and last name?", sources: src([17, "A Q3", "Name"]) }),
  field({ ...R, id: "employer_coverage_person.is_eligible", type: "boolean", ask: "Could this person get health coverage through this employer, even if not enrolled now?", sources: src([17, "A Q3", "Eligible for health coverage through this employer?"]) }),
  field({ ...R, id: "employer_coverage_person.enrollment_date", type: "text", check: { maxLength: 60 }, when: eq("employer_coverage_person.is_eligible", true), ask: "When can this person enroll?", sources: src([17, "A Q3", "If yes, when can this person enroll in coverage?"]), notes: ["Free text: the form does not ask for a date format."] }),
  field({ ...X, id: "employer_coverage.employer_name", type: "text", ask: "Employer or company name", sources: src([17, "A Q4", "Employer/Company Name"]) }),
  field({ ...X, id: "employer_coverage.contact", type: "text", ask: "Person or department to contact about employee health coverage", sources: src([17, "A Q5", "Person or Department we can contact about employee health coverage"]) }),
  field({ ...X, id: "employer_coverage.employer_address", type: "address", ask: "Employer contact address", sources: src([17, "A Q6", "Employer Contact Address"], [17, "A Q7", "City"], [17, "A Q8", "State"], [17, "A Q9", "Zip Code"]) }),
  field({ ...X, id: "employer_coverage.employer_phone", type: "phone", ask: "Employer contact phone number", sources: src([17, "A Q10", "Employer Contact Phone Number"]) }),
  field({ ...X, id: "employer_coverage.ein", type: "sensitive_id", ask: "Employer identification number", sources: src([17, "A Q11", "Employer Identification Number (EIN)"]) }),
  field({ ...X, id: "employer_coverage.employer_email", type: "email", ask: "Employer email address", sources: src([17, "A Q12", "Employer E-mail Address"]) }),
  field({ ...X, id: "employer_coverage.meets_minimum_value", type: "boolean", ask: "Does the employer offer a health plan that meets the minimum value standard?", help: "A plan meets the standard if it pays at least 60% of the total cost of medical services for a standard population and offers substantial coverage of hospital and doctor services.", sources: src([17, "A Q13", "Does the employer offer a health plan that meets the minimum value standard?"]) }),
  // "NO. Stop and return this form to the employee."
  field({ ...X, id: "employer_coverage.lowest_premium", type: "money", check: { min: 0 }, when: eq("employer_coverage.meets_minimum_value", true), ask: "Lowest-cost employee-only premium that meets the minimum value standard", help: "Do not include family plans.", sources: src([17, "A Q14a", "Employee would pay this premium"]) }),
  field({ ...X, id: "employer_coverage.premium_frequency", type: "enum", when: eq("employer_coverage.meets_minimum_value", true), options: printed(["weekly", "Weekly"], ["biweekly", "Every 2 Weeks"], ["twice_monthly", "Twice a Month"], ["monthly", "Once a Month"], ["quarterly", "Quarterly"], ["yearly", "Yearly"]), ask: "How often the employee would pay it", sources: src([17, "A Q14b", "Employee would pay this amount"]) }),
];

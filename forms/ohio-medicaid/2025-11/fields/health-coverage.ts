import { eq, or } from "../../../../src/core/form-engine/rule-types";
import type { FieldDef } from "../../../../src/core/form-engine/types";
import { field, printed, src } from "../define";
import { HOUSEHOLD, wantsCoverage } from "../rules";

const S = { section: "step_5" } as const;
const G = { ...S, group: "current_coverage" } as const;
const employerOrOther = or(eq("current_coverage.type", "employer"), eq("current_coverage.type", "other"));

/** Step 5. One record per coverage, so several employer plans fit (the page prints one). */
export const healthCoverageFields: FieldDef[] = [
  field({ ...S, id: "coverage.anyone_enrolled", type: "boolean", ask: "Thinking only of the people who need health coverage: is any of them enrolled in coverage now?", sources: src([11, "Step 5 Q1", "Is anyone enrolled in health coverage now from the following?"]), notes: ["Printed as a question without Yes/No boxes; the checked coverage types are the answer.", "REVIEW: the step says 'Answer these questions for anyone who needs health coverage' but prints no skip, so it is always asked."],
    issues: [["step_5_scope", "Step 5 is “for anyone who needs health coverage”, but the form does not say to skip it when nobody does."]] }),
  field({
    ...G, id: "current_coverage.type", type: "enum", ask: "What type of coverage is it?",
    options: printed(["medicaid", "Medicaid"], ["medicare", "Medicare"], ["va", "VA Health Care Programs"], ["peace_corps", "Peace Corps"], ["tricare", "Tricare"], ["employer", "Employer Insurance"], ["other", "Other"]),
    help: "Tricare: do not choose it if you have direct care or Line of Duty.", sources: src([11, "Step 5 Q1", "Type of Coverage"]),
  }),
  field({ ...G, id: "current_coverage.other_type", type: "text", check: { maxLength: 60 }, when: eq("current_coverage.type", "other"), ask: "What kind of coverage is it?", sources: src([11, "Step 5 Q1", "Other – Type"]) }),
  field({ ...G, id: "current_coverage.covered_people", type: "record_refs", check: { refGroup: HOUSEHOLD, refWhere: wantsCoverage }, ask: "Who has this coverage?", help: "Only people who need health coverage are listed here.", sources: src([11, "Step 5 Q1", "Individual(s) Receiving This Coverage"]) }),
  field({ ...G, id: "current_coverage.insurance_name", type: "text", check: { maxLength: 120 }, when: employerOrOther, ask: "What is the name of the health insurance?", sources: src([11, "Step 5 Q1", "Name of health insurance"]) }),
  field({ ...G, id: "current_coverage.policy_number", type: "sensitive_id", status: "manual_only", when: employerOrOther, ask: "The policy number is written by hand on the official form and is not collected here.", sources: src([11, "Step 5 Q1", "Policy Number"]) }),
  field({ ...G, id: "current_coverage.is_cobra", type: "boolean", when: eq("current_coverage.type", "employer"), ask: "Is this COBRA coverage?", sources: src([11, "Step 5 Q1", "Is this COBRA coverage?"]) }),
  field({ ...G, id: "current_coverage.is_retiree_plan", type: "boolean", when: eq("current_coverage.type", "employer"), ask: "Is this a retiree health plan?", sources: src([11, "Step 5 Q1", "Is this a retiree health plan?"]) }),
  field({ ...G, id: "current_coverage.is_limited_benefit", type: "boolean", when: eq("current_coverage.type", "other"), ask: "Is this a limited-benefit plan, like a school accident policy?", sources: src([11, "Step 5 Q1", "Is this a limited-benefit plan (like a school accident policy?)"]) }),
  field({ ...S, id: "coverage.job_coverage_offered", type: "boolean", ask: "Is anyone listed on this application offered health coverage from a job?", help: "This is about everyone on the application, whether or not they need coverage. Check yes even if the coverage is from someone else's job, such as a parent or spouse.", sources: src([11, "Step 5 Q2", "Is anyone listed on this application offered health coverage from a job?"]) }),
];

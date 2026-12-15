import { always } from "../../../src/core/form-engine/rule-types";
import type { SectionDef } from "../../../src/core/form-engine/types";
import { appendixAApplies, appendixBApplies, appendixCApplies, appendixDApplies, appendixEApplies } from "./rules";

/** Form order. "setup" is the engine's own; it is not part of ODM 07216. */
export const sections: SectionDef[] = [
  { id: "setup", title: "Who is taking part", pages: [], applicability: always, implementation: "implemented", notes: "Engine questions. Keep the person answering, the Step 1 contact and Person 1 distinct." },
  { id: "step_1", title: "Step 1: Tell us about yourself (the applicant)", pages: [5], applicability: always, implementation: "implemented" },
  { id: "step_2", title: "Step 2: Who do you need to include on this application?", pages: [6, 7, 8, 9, 23, 24], applicability: always, implementation: "implemented" },
  { id: "step_3", title: "Step 3: Current job and income information", pages: [10, 11], applicability: always, implementation: "implemented" },
  { id: "step_4", title: "Step 4: American Indian or Alaska Native family member(s)", pages: [11], applicability: always, implementation: "implemented" },
  { id: "step_5", title: "Step 5: Your family's health coverage", pages: [11], applicability: always, implementation: "implemented" },
  { id: "step_6", title: "Step 6: Read and sign this application", pages: [12, 13], applicability: always, implementation: "manual_only" },
  { id: "step_7", title: "Step 7: What to do when you complete this application", pages: [13], applicability: always, implementation: "informational" },
  { id: "appendix_a", title: "Appendix A: Health coverage from jobs", pages: [17], applicability: appendixAApplies, implementation: "defined_only", notes: "Questions 4-14 are for the employer." },
  { id: "appendix_b", title: "Appendix B: American Indian or Alaska Native family member", pages: [19], applicability: appendixBApplies, implementation: "defined_only" },
  { id: "appendix_c", title: "Appendix C: Assistance with completing this application", pages: [21, 22], applicability: appendixCApplies, implementation: "manual_only" },
  { id: "appendix_d", title: "Appendix D: Additional person", pages: [23, 24], applicability: appendixDApplies, implementation: "implemented", notes: "No fields of its own: extra people are household_member records in Step 2. This section only says when the printed pages are needed." },
  { id: "appendix_e", title: "Appendix E: Medicaid for the aged, blind, or disabled", pages: [25, 26, 27], applicability: appendixEApplies, implementation: "defined_only" },
];

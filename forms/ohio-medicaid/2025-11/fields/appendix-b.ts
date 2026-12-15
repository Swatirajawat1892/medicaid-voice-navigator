import { eq } from "../../../../src/core/form-engine/rule-types";
import type { FieldDef } from "../../../../src/core/form-engine/types";
import { field, FREE_FREQUENCY, src } from "../define";

const G = { section: "appendix_b", group: "ai_an_person", status: "defined_only" } as const;

/** Appendix B, page 19. The name (Q1) comes from the linked household member. */
export const appendixBFields: FieldDef[] = [
  field({ ...G, id: "ai_an_person.is_tribe_member", type: "boolean", ask: "Is {name} a member of a federally recognized tribe?", self: "Are you a member of a federally recognized tribe?", sources: src([19, "B Q2", "Member of a federally recognized tribe?"]) }),
  field({ ...G, id: "ai_an_person.tribe_name", type: "text", check: { maxLength: 120 }, when: eq("ai_an_person.is_tribe_member", true), ask: "What is the name of the tribe?", sources: src([19, "B Q2", "If yes, tribe name"]) }),
  field({ ...G, id: "ai_an_person.received_ihs_service", type: "boolean", ask: "Has {name} ever received a service from the Indian Health Service, a tribal health program or an urban Indian health program, or through a referral from one?", sources: src([19, "B Q3", "Has this person ever received a service from the Indian Health Service, a tribal health program, or urban Indian health program, or through a referral from one of these programs?"]) }),
  field({ ...G, id: "ai_an_person.eligible_for_ihs_service", type: "boolean", when: eq("ai_an_person.received_ihs_service", false), ask: "Is {name} eligible to get services from one of these programs?", sources: src([19, "B Q3", "If no, is this person eligible to get services from the Indian Health Service, a tribal health program, or urban Indian health program, or through a referral from one of these programs?"]) }),
  field({ ...G, id: "ai_an_person.excluded_income_amount", type: "money", check: { min: 0 }, required: "optional", ask: "How much of the reported income comes from tribal payments, trust land or selling items of cultural significance?", sources: src([19, "B Q4", "Certain money received may not be counted for Medicaid or the Children’s Health Insurance Program (CHIP). List any income (amount and how often) reported on your application that includes money from these sources"]), notes: ["One amount and one frequency are printed for three kinds of source. In the PDF the amount boxes are misnamed 'How Often'."] }),
  field({ ...G, id: "ai_an_person.excluded_income_frequency", type: "enum", options: FREE_FREQUENCY, when: { op: "exists", field: "ai_an_person.excluded_income_amount" }, ask: "How often is it received?", sources: src([19, "B Q4", "How Often?"]) }),
];

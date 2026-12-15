import { always } from "../../../../src/core/form-engine/rule-types";
import type { FieldDef } from "../../../../src/core/form-engine/types";
import { field, printed, src } from "../define";

const M = { section: "appendix_c", status: "manual_only" } as const;
const signed = { section: "appendix_c", status: "manual_only", type: "signature", when: always } as const;
const byHand = "This part is completed by the person on the form.";

/** Step 6 and Appendix C: legal authorizations and signatures. People complete these; the engine only knows they exist. */
export const appendixCFields: FieldDef[] = [
  field({ section: "step_6", status: "manual_only", id: "step_6.signed_by_representative", type: "boolean", required: "optional", ask: byHand, sources: src([13, "Step 6", "Check here if you are an authorized representative."]) }),
  field({ section: "step_6", status: "manual_only", id: "step_6.signature", type: "signature", ask: byHand, sources: src([13, "Step 6", "Signature"]) }),
  field({ section: "step_6", status: "manual_only", id: "step_6.signature_date", type: "date", ask: byHand, sources: src([13, "Step 6", "Date (mm/dd/yyyy)"]) }),

  field({ ...M, id: "representative.applicant_name", type: "text", ask: byHand, sources: src([21, "C1 Q1", "Name of Applicant/Recipient"], [22, "C2 Q1", "Name of Applicant/Recipient"]) }),
  field({ ...M, id: "representative.applicant_ssn", type: "sensitive_id", ask: byHand, sources: src([21, "C1 Q2", "Social Security Number"], [22, "C2 Q2", "Social Security Number"]) }),
  field({ ...M, id: "representative.name", type: "text", ask: byHand, sources: src([21, "C1 Q3", "Name of Authorized Representative"]) }),
  field({ ...M, id: "representative.title", type: "text", required: "optional", ask: byHand, sources: src([21, "C1 Q4", "Title"]) }),
  field({ ...M, id: "representative.organization", type: "text", required: "optional", ask: byHand, sources: src([21, "C1 Q5", "Company/Organization"]) }),
  field({ ...M, id: "representative.mailing_address", type: "address", ask: byHand, sources: src([21, "C1 Q6", "Mailing Address"], [21, "C1 Q7", "Apartment or Suite Number"], [21, "C1 Q8", "City"], [21, "C1 Q9", "State"], [21, "C1 Q10", "Zip Code"]) }),
  field({ ...M, id: "representative.home_phone", type: "phone", required: "optional", ask: byHand, sources: src([21, "C1 Q11", "Home Phone"]) }),
  field({ ...M, id: "representative.work_phone", type: "phone", required: "optional", ask: byHand, sources: src([21, "C1 Q12", "Work Phone"]) }),
  field({ ...M, id: "representative.email", type: "email", required: "optional", ask: byHand, sources: src([21, "C1 Q13", "Email Address"]) }),
  field({
    ...M, id: "representative.authorized_actions", type: "multi_select", ask: byHand,
    options: printed(
      ["all_matters", "Act on my behalf in all matters with the agency"], ["assist_application", "Assist with my application/renewal for benefits"], ["provide_verifications", "Provide verifications to the CDJFS on my behalf"],
      ["state_hearing", "Represent me at a state hearing"], ["correspondence", "Receive and respond to copies of all correspondences"], ["financial_medical_information", "Discuss and receive information regarding my financial and medical information"], ["other", "Other"],
    ),
    sources: src([21, "C1 Q14", "I authorize my representative to do the following on my behalf"]),
    notes: ["'All matters' OR specific actions, as printed."],
  }),
  field({ ...M, id: "representative.other_actions", type: "text", required: "optional", ask: byHand, sources: src([21, "C1 Q14", "Other (please specify)"]) }),
  field({ ...M, id: "representative.authority_until", type: "text", ask: byHand, sources: src([21, "C1 Q15", "This authority lasts until"]) }),
  field({ ...signed, id: "representative.grantor_signature", ask: byHand, sources: src([21, "C1 Q16", "Signature of Person Granting Authority"]) }),
  field({ ...M, id: "representative.grantor_signature_date", type: "date", ask: byHand, sources: src([21, "C1 Q17", "Date"]) }),
  field({ ...signed, id: "representative.representative_signature", ask: byHand, sources: src([21, "C1 Q18", "Signature of Authorized Representative"]) }),
  field({ ...M, id: "representative.signature_title", type: "text", required: "optional", ask: byHand, sources: src([21, "C1 Q19", "Title (if employee of an organization)"]) }),
  field({ ...M, id: "representative.representative_signature_date", type: "date", ask: byHand, sources: src([21, "C1 Q20", "Date"]) }),
  // Section 2 is needed only if the authorization covers PHI; that choice is made by hand, so these stay optional here.
  field({ ...M, id: "phi_authorization.information", type: "text", required: "optional", ask: byHand, sources: src([22, "C2 Q3", "This protected health information may be disclosed"]) }),
  field({ ...M, id: "phi_authorization.purpose", type: "text", required: "optional", ask: byHand, sources: src([22, "C2 Q4", "The information is being released for the following purpose(s)"]) }),
  field({ ...M, id: "phi_authorization.expires", type: "text", required: "optional", ask: byHand, sources: src([22, "C2 Terms", "This authorization expires on the following date or event"]) }),
  field({ ...signed, id: "phi_authorization.signature", required: "optional", ask: byHand, sources: src([22, "C2 Q5", "Signature of Applicant/Recipient"]) }),
  field({ ...M, id: "phi_authorization.signature_date", type: "date", required: "optional", ask: byHand, sources: src([22, "C2 Q6", "Date"]) }),
  field({ ...M, id: "phi_authorization.signer_authority", type: "text", required: "optional", ask: byHand, sources: src([22, "C2", "please describe the authority to act on the individual’s behalf"]), notes: ["The PDF has no fillable widget for this answer."] }),
];

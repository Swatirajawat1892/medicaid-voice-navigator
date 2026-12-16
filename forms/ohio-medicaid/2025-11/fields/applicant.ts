import { eq, or } from "../../../../src/core/form-engine/rule-types";
import type { FieldDef } from "../../../../src/core/form-engine/types";
import { field, printed, src, unprinted } from "../define";

const S = "step_1";

/** Setup (engine) and Step 1. The Step 1 person is the application's contact; nothing is copied to Person 1 automatically. */
export const applicantFields: FieldDef[] = [
  field({
    id: "parties.respondent_role", section: "setup", type: "enum", origin: "engine", sources: [],
    ask: "Are you the contact person for this application, an authorized representative, or someone helping to fill it out?",
    options: unprinted(["contact_person", "The contact person"], ["authorized_representative", "An authorized representative"], ["helper", "Someone helping"]),
    help: "The contact person is the adult in the family whom the agency contacts about this application. An authorized representative was chosen in writing, or legally appointed, to act for the applicant. Anyone else who fills it out with or for them, such as a relative or healthcare staff, is helping.",
  }),
  field({
    id: "parties.contact_is_person_1", section: "setup", type: "boolean", origin: "engine", sources: [],
    ask: "Should the contact person be listed first in the household?", self: "Should you be listed first in the household?", relative: true,
    help: "The form calls the person listed first Person 1. Everyone else is listed by how they are related to that person.",
    issues: [["step_1_subject", "The form says both that Step 1 is about “the person for whom you are applying” and that it is about “the contact person”. Nothing is copied between Step 1 and Person 1."]],
    notes: ["Step 1 may describe the applicant or the contact adult; Step 2 starts with 'yourself'. The form never links them, so the engine asks and copies nothing."],
  }),
  field({
    id: "parties.wants_authorized_representative", section: "setup", type: "boolean", origin: "engine", sources: [],
    ask: "Should an authorized representative be named for this application?", self: "Would you like to name an authorized representative who can act for you on this application?",
    when: or(eq("parties.respondent_role", "contact_person"), eq("parties.respondent_role", "helper")),
    help: "An authorized representative is a trusted person who may talk about this application, see its information and act for the applicant. Helping to fill it out does not need one. Naming one needs Appendix C, signed by both people.",
    notes: ["The form has no question that activates Appendix C.", "Not asked when the person answering is the authorized representative: Appendix C is needed then anyway."],
  }),

  field({ id: "applicant.first_name", section: S, type: "person_name", ask: "What is the contact person's first name?", self: "What is your first name?", sources: src([5, "Step 1 Q1", "First name"]) }),
  field({ id: "applicant.middle_name", section: S, type: "person_name", required: "optional", ask: "What is {name}'s middle name, if any?", self: "What is your middle name, if you have one?", sources: src([5, "Step 1 Q1", "Middle name"]) }),
  field({ id: "applicant.last_name", section: S, type: "person_name", ask: "What is {name}'s last name?", self: "What is your last name?", sources: src([5, "Step 1 Q1", "Last name"]) }),
  field({ id: "applicant.suffix", section: S, type: "text", required: "optional", check: { maxLength: 10 }, ask: "Is there a suffix, such as Junior or Senior?", sources: src([5, "Step 1 Q1", "Suffix"]) }),
  field({ id: "applicant.is_homeless", section: S, type: "boolean", ask: "Is {name} currently homeless?", self: "Are you currently homeless?",
    issues: [["homeless_address", "The form does not say whether a home address is still needed when the homeless box is checked."]], sources: src([5, "Step 1 Q2", "Check here if you are Homeless"]), notes: ["Printed as a single checkbox. An unchecked box is not recorded as No until the person says so."] }),
  field({
    id: "applicant.home_address", section: S, type: "address", required: { optionalWhen: eq("applicant.is_homeless", true) },
    ask: "What is {name}'s home address, including apartment, city, state, zip code and county?", self: "What is your home address, including apartment, city, state, zip code and county?",
    sources: src([5, "Step 1 Q2", "Home address"], [5, "Step 1 Q3", "Apartment or suite number"], [5, "Step 1 Q4", "City"], [5, "Step 1 Q5", "State"], [5, "Step 1 Q6", "Zip code"], [5, "Step 1 Q7", "County"]),
    notes: ["The form does not say whether an address is still needed when the homeless box is checked; the engine keeps the question but makes it optional."],
  }),
  field({ id: "applicant.mailing_address_differs", section: S, type: "boolean", origin: "instruction_gate", ask: "Is {name}'s mailing address different from the home address?", self: "Is your mailing address different from your home address?", sources: src([5, "Step 1 Q8", "if different from home address"]) }),
  field({
    id: "applicant.mailing_address", section: S, type: "address", when: eq("applicant.mailing_address_differs", true), ask: "What is {name}'s mailing address?", self: "What is your mailing address?",
    sources: src([5, "Step 1 Q8", "Mailing address"], [5, "Step 1 Q9", "Apartment or suite number"], [5, "Step 1 Q10", "City"], [5, "Step 1 Q11", "State"], [5, "Step 1 Q12", "Zip code"], [5, "Step 1 Q13", "County"]),
  }),
  field({ id: "applicant.phone", section: S, type: "phone", ask: "What is the best phone number to reach {name}?", self: "What is the best phone number to reach you?", sources: src([5, "Step 1 Q14", "Phone number"]) }),
  field({ id: "applicant.other_phone", section: S, type: "phone", required: "optional", ask: "Is there another phone number we can use?", sources: src([5, "Step 1 Q15", "Other phone number"]) }),
  field({ id: "applicant.wants_email", section: S, type: "boolean", ask: "Does {name} want to get information about this application by email?", self: "Would you like to get information about this application by email?", sources: src([5, "Step 1 Q16", "Do you want to get information about this application by e-mail?"]) }),
  field({ id: "applicant.email", section: S, type: "email", when: eq("applicant.wants_email", true), ask: "What is {name}'s email address?", self: "What is your email address?", sources: src([5, "Step 1 Q16", "E-mail address"]) }),
  field({ id: "applicant.preferred_language", section: S, type: "text", required: "optional", check: { maxLength: 60 }, ask: "Is there a language other than English that {name} prefers to speak or read?", self: "Is there a language other than English you prefer to speak or read?", sources: src([5, "Step 1 Q17", "What is your preferred spoken or written language (if not English)?"]) }),
  field({
    id: "application.voter_registration_choice", section: S, type: "enum", status: "manual_only", required: "optional",
    ask: "The voter registration choice is made by the person on the form.",
    options: printed(["register", "Yes, I want to register."], ["do_not_register", "No, I do not want to register to vote."]),
    help: "Applying to register or declining to register to vote will not affect the amount of assistance that you'll be provided by this agency.",
    sources: src([5, "Step 1 Q18", "If you are not registered to vote where you live now, would you like to apply to register to vote today?"]),
    notes: ["Never defaulted. The form treats no choice as a decision not to register at this time."],
  }),
  field({
    id: "application.health_programs", section: S, type: "multi_select", ask: "Which health coverage programs is this application for?", self: "Which health coverage programs would you like to apply for?",
    options: printed(
      ["families", "Medicaid for Adults, Children, or Families"],
      ["aged_blind_disabled", "Medicaid for the Aged, Blind, or Disabled"],
      ["long_term_care", "Long-Term Care"],
      ["medicare_premium_assistance", "Medicare Premium Assistance Programs"],
    ),
    help: "Program descriptions are printed on page 4.",
    sources: src([5, "Step 1 Q19", "For which health coverage programs would you like to apply?"]),
  }),
  field({
    id: "application.additional_programs", section: S, type: "multi_select", required: "optional", ask: "Should this application also include Help Me Grow or WIC?", self: "Would you also like to apply for Help Me Grow or WIC?",
    options: printed(["help_me_grow", "Help Me Grow (HMG)"], ["wic", "Special Supplemental Nutrition Program for Women, Infants, and Children (WIC)"]),
    help: "Program descriptions are printed on page 4.",
    sources: src([5, "Step 1 Q20", "For which additional programs would you like to apply?"]),
  }),
];

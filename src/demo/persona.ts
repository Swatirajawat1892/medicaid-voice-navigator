import type { Step } from "@/core/voice/steps";

/** What the simulated caller says, and what the simulated model makes of it. */
export interface Utterance {
  say: string;
  /** Null: the voice server understands it without the model ("yes", "skip that"). */
  tool: [name: string, args: unknown] | null;
}
const answer = (say: string, value: unknown): Utterance => ({ say, tool: ["propose_answer", { value }] });
const YES = answer("Yes.", "yes");
const NO = answer("No.", "no");
const SKIP: Utterance = { say: "Skip that for now.", tool: ["defer_question", { as: "later" }] };
const NONE: Utterance = { say: "I don't have one.", tool: ["defer_question", { as: "blank" }] };

/** SYNTHETIC: an invented family. Keys are question IDs; `Name:` narrows one to that person. */
const ANSWERS: Readonly<Record<string, Utterance>> = {
  "parties.respondent_role": answer("It's for me.", "contact_person"),
  "parties.contact_is_person_1": YES,
  "parties.wants_authorized_representative": NO,
  "applicant.first_name": answer("Maria.", "Maria"),
  "applicant.middle_name": NONE,
  "applicant.last_name": answer("Example.", "Example"),
  "applicant.suffix": NONE,
  "applicant.is_homeless": NO,
  "applicant.home_address": answer("100 Sample Street, Columbus, Ohio 43004.", { line1: "100 Sample Street", city: "Columbus", state: "OH", zip: "43004" }),
  "applicant.mailing_address_differs": NO,
  "applicant.phone": answer("614 555 0100.", "6145550100"),
  "applicant.wants_email": NO,
  "application.health_programs": answer("Medicaid for families.", ["families"]),
  "person.first_name": answer("Maria.", "Maria"),
  "person.middle_name": NONE,
  "person.last_name": answer("Example.", "Example"),
  "person.date_of_birth": answer("March 14th, 1988.", "1988-03-14"),
  "person.sex": answer("Female.", "female"),
  "Daniel:person.lives_with_person_1": YES,
  "Daniel:person.sex": answer("Male.", "male"),
  "person.is_married": YES,
  "person.wants_health_coverage": YES,
  "Lucia:person.sex": answer("Female.", "female"),
  "Lucia:person.claimed_as_dependent": YES,
  "Lucia:person.requests_in_home_or_nursing_care": NO,
  "Lucia:person.is_us_citizen_or_national": YES,
  "Lucia:person.date_of_birth": answer("November 20th, 2016.", "2016-11-20"),
  "Lucia:person.lives_with_person_1": YES,
  "Lucia:person.is_married": NO,
  "Lucia:person.wants_health_coverage": YES,
  "Lucia:person.plans_to_file_taxes": NO,
  "Lucia:person.daily_activity_limitation": NO,
  "employment.employer_name": answer("Sample Bakery.", "Sample Bakery"),
  "employment.gross_pay": answer("850 dollars before taxes.", "850"),
  "employment.pay_frequency": answer("Every two weeks.", "biweekly"),
  "income.anyone_left_job": NO,
  "income.has_other_income": NO,
};

/** Tries per question before the caller skips it, so the demo can never get stuck. */
const MAX_TRIES = 2;

/** Answers whatever the conversation really asks, also after the form was changed by hand. */
export function createPersona(o: { /** Says this once, when a question about `about` comes up. */ asksFor?: { about: string; person: string } | undefined } = {}) {
  const tries = new Map<string, number>();
  let asked = false;
  return (step: Step, personLabel: string | null): Utterance | null => {
    if (step.kind === "done") return null;
    if (step.kind === "confirm") return { say: "Yes, that's right.", tool: null };
    if (step.kind === "review") return { say: "Yes, that's still right.", tool: null };
    if ("group" in step) {
      if (step.kind === "more") return { say: step.group.isPeople ? "No, that's everyone." : "No, that's all.", tool: ["complete_collection", { list: step.group.groupId }] };
      return step.yesAdds ? { say: "Yes.", tool: ["add_record", { list: step.group.groupId }] } : SKIP;
    }
    if (o.asksFor && !asked && personLabel === o.asksFor.about) {
      asked = true;
      return { say: `Can we do ${o.asksFor.person}'s questions first?`, tool: ["select_record", { person: o.asksFor.person }] };
    }
    const n = (tries.get(step.id) ?? 0) + 1;
    tries.set(step.id, n);
    if (n > MAX_TRIES) return SKIP;
    const id = step.field.address.fieldId;
    return ANSWERS[`${personLabel}:${id}`] ?? (personLabel === null || personLabel === "Maria" || personLabel === "Person 1" || !id.startsWith("person.") ? ANSWERS[id] : undefined) ?? (step.field.required ? SKIP : NONE);
  };
}
export type Persona = ReturnType<typeof createPersona>;

import { createFormState, type FormState, planQuestions, setAside, setCollection } from "@/core/form-engine";
import { ohioMedicaidRegistry as registry } from "@forms/ohio-medicaid/2025-11";
import { scenario, syntheticHousehold } from "@forms/ohio-medicaid/2025-11/synthetic-application";
import { createPersona, type Persona } from "./persona";

/** Parts of the demo. Each starts from an application prepared with the real form engine. */
export interface Chapter {
  id: "start" | "household" | "pay" | "review";
  title: string;
  about: string;
  start: () => FormState;
  persona: () => Persona;
  /** Screen to open on. */
  screen?: "review";
}

/** Leaves everything open before `until` for later, the way a person would with "Skip for now". */
function skipUntil(state: FormState, until: (item: { section: string; fieldId: string | null; recordId: string | null }) => boolean): FormState {
  let s = state;
  for (let i = 0; i < 400; i++) {
    const item = planQuestions(registry, s)[0];
    const at = item && "address" in item ? item.address : null;
    if (!item || until({ section: item.section, fieldId: at?.fieldId ?? null, recordId: at?.recordId ?? null })) return s;
    const r = "address" in item ? setAside(registry, s, item.address, "deferred") : setCollection(registry, s, item.groupId, "deferred");
    if (!r.ok) throw new Error(`demo: ${r.code}`);
    s = r.state;
  }
  throw new Error("demo: the prepared application never gets there");
}

const applicant = () =>
  scenario(registry)
    .setAll(null, { "parties.respondent_role": "contact_person", "parties.contact_is_person_1": true, "parties.wants_authorized_representative": false })
    .setAll(null, {
      "applicant.first_name": "Maria", "applicant.last_name": "Example", "applicant.is_homeless": false, "applicant.home_address": { line1: "100 Sample Street", city: "Columbus", state: "Ohio", zip: "43004" },
      "applicant.mailing_address_differs": false, "applicant.phone": "(614) 555-0100", "applicant.wants_email": false, "application.health_programs": ["families"],
    });

/** Maria is done, Daniel and Lucia are not. */
function household() {
  const s = applicant();
  const maria = s.add("household_member", { tag: "person_1" });
  s.setAll(maria, { "person.first_name": "Maria", "person.last_name": "Example", "person.date_of_birth": "03/14/1988", "person.sex": "female", "person.is_married": true, "person.wants_health_coverage": true });
  const daniel = s.add("household_member", { tag: "additional" });
  s.setAll(daniel, { "person.first_name": "Daniel", "person.last_name": "Example", "person.relationship_to_person_1": "Husband", "person.date_of_birth": "1986-07-02" });
  const lucia = s.add("household_member", { tag: "additional" });
  s.setAll(lucia, { "person.first_name": "Lucia", "person.last_name": "Example", "person.relationship_to_person_1": "Daughter" });
  return { s, maria, daniel };
}
function pay(): FormState {
  const { s, maria } = household();
  s.close("household_member").set("income.employment_statuses", ["employed"]);
  s.add("employment", { parentId: maria });
  return skipUntil(s.state, (i) => i.fieldId === "employment.employer_name");
}

/** The example family, with one answer still waiting for a yes and coverage from a job, so that every state can be seen. */
function review(): FormState {
  const { scenario: s, ids } = syntheticHousehold();
  return s.set("coverage.job_coverage_offered", true).propose("employment.pay_frequency", "weekly", ids.job2).state;
}

export const CHAPTERS: readonly Chapter[] = [
  { id: "start", title: "Start", about: "A new application. Three parts of a name are read back together.", start: () => createFormState(registry), persona: () => createPersona() },
  { id: "household", title: "Household", about: "Maria asks to continue with Lucia. Every answer stays with its person.", start: () => { const h = household(); return skipUntil(h.s.state, (i) => i.recordId === h.daniel); }, persona: () => createPersona({ asksFor: { about: "Daniel", person: "Lucia" } }) },
  { id: "pay", title: "Job and pay", about: "The amount and how often it is paid are confirmed together.", start: pay, persona: () => createPersona() },
  { id: "review", title: "Review", about: "What is confirmed, what is missing and what is done by hand.", start: review, persona: () => createPersona(), screen: "review" },
];

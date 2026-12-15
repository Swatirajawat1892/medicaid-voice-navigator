import type { Rule } from "../../../src/core/form-engine/rule-types";
import { always } from "../../../src/core/form-engine/rule-types";
import type { FieldDef, FieldOption, ImplementationStatus, SourceRef } from "../../../src/core/form-engine/types";

export const FORM_ID = "ohio_odm_07216";
export const SCHEMA_VERSION = "2025-11.2";

/** [page, question reference, wording printed on the form] */
export type Printed = [page: number, question: string, label: string];

export const src = (...items: Printed[]): SourceRef[] => items.map(([page, question, label]) => ({ page, question, label }));
/** The same person question as printed for Person 1, Person 2 and Appendix D. null: not printed there. */
export const people = (person1: Printed | null, person2: Printed | null, appendixD: Printed | null): SourceRef[] =>
  ([["person_1", person1], ["person_2", person2], ["appendix_d", appendixD]] as const).flatMap(([variant, p]) => (p ? [{ variant, page: p[0], question: p[1], label: p[2] }] : []));

/** Options as [value, printed label]. */
export const printed = (...items: [string, string][]): FieldOption[] => items.map(([value, label]) => ({ value, label, printedOnForm: true }));
export const unprinted = (...items: [string, string][]): FieldOption[] => items.map(([value, label]) => ({ value, label, printedOnForm: false }));

interface Spec {
  id: string;
  section: string;
  group?: string;
  type: FieldDef["dataType"];
  /** Neutral wording, right whoever is answering; {name} is the person, {primary} is Person 1 or "you". */
  ask: string;
  /** Wording when the person answering is the person asked about. */
  self?: string;
  sources: SourceRef[];
  options?: FieldOption[];
  check?: FieldDef["validation"];
  when?: Rule;
  required?: FieldDef["requirement"];
  help?: string;
  precondition?: string;
  origin?: FieldDef["origin"];
  status?: ImplementationStatus;
  notes?: string[];
  /** Compared with Person 1, so reviewed when Person 1 is replaced. */
  relative?: boolean;
  /** Unresolved questions about the form: [id, text shown for review, printed variant it concerns]. */
  issues?: [id: string, text: string, variant?: string][];
}

const MODE: Partial<Record<ImplementationStatus, FieldDef["collectionMode"]>> = { manual_only: "manual_only", external_party: "external_party", informational: "informational" };

export function field(s: Spec): FieldDef {
  const status = s.status ?? "implemented";
  const signature = s.type === "signature";
  const mode = signature ? "human_signature" : (MODE[status] ?? "conversational");
  return {
    id: s.id,
    formId: FORM_ID,
    schemaVersion: SCHEMA_VERSION,
    section: s.section,
    scope: s.group ? { kind: "group", groupId: s.group } : { kind: "application" },
    dataType: s.type,
    origin: s.origin ?? "official",
    sources: s.sources,
    question: { default: s.ask, ...(s.self ? { self: s.self } : {}) },
    ...(s.help ? { help: s.help } : {}),
    ...(s.options ? { options: s.options } : {}),
    validation: s.check ?? {},
    applicability: s.when ?? always,
    requirement: s.required ?? "required",
    ...(s.precondition ? { statedPrecondition: s.precondition } : {}),
    collectionMode: mode,
    confirmation: mode === "informational" ? "none" : mode !== "conversational" ? "human_only" : s.type === "person_name" ? "explicit_spelled" : "explicit",
    implementation: status,
    ...(s.notes ? { reviewNotes: s.notes } : {}),
    ...(s.relative ? { relativeToPrimary: true } : {}),
    ...(s.issues ? { openIssues: s.issues.map(([id, text, variant]) => ({ id, text, ...(variant ? { variant } : {}) })) } : {}),
  };
}

/** Frequencies: Step 3 prints weekly, biweekly and monthly as examples next to a free-text box. */
export const STEP3_PAY_FREQUENCY: FieldOption[] = [
  ...printed(["weekly", "Weekly"], ["biweekly", "Biweekly"]),
  ...unprinted(["twice_monthly", "Twice a month"]),
  ...printed(["monthly", "Monthly"]),
  ...unprinted(["yearly", "Yearly"], ["other", "Other"]),
];
export const FREE_FREQUENCY: FieldOption[] = STEP3_PAY_FREQUENCY.map((o) => ({ ...o, printedOnForm: false }));

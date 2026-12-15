import type { z } from "zod";
import type {
  FieldDefinitionSchema, FormDefinitionSchema, GroupDefinitionSchema, IMPLEMENTATION_STATUSES, OptionSchema, SectionDefinitionSchema, SourceRefSchema,
} from "./schema";

export type FieldDef = z.infer<typeof FieldDefinitionSchema>;
export type GroupDef = z.infer<typeof GroupDefinitionSchema>;
export type SectionDef = z.infer<typeof SectionDefinitionSchema>;
export type FormDefinition = z.infer<typeof FormDefinitionSchema>;
export type FieldOption = z.infer<typeof OptionSchema>;
export type SourceRef = z.infer<typeof SourceRefSchema>;
export type ImplementationStatus = (typeof IMPLEMENTATION_STATUSES)[number];

/** undetermined: a dependency is not settled yet. Never treated as not_applicable. */
export type Applicability = "applicable" | "not_applicable" | "undetermined";

// ---------- values ----------
export interface MoneyValue {
  currency: "USD";
  cents: number;
  basis?: "gross";
}
export interface AddressValue {
  line1: string;
  unit: string | null;
  city: string;
  state: string;
  zip: string;
  county: string | null;
}
export type FieldValue = string | number | boolean | string[] | MoneyValue | AddressValue;

// ---------- answers ----------
export const ANSWER_STATUSES = [
  "unanswered", "proposed", "prefilled", "confirmed", "deferred", "declined", "needs_clarification", "not_applicable",
] as const;
export type AnswerStatus = (typeof ANSWER_STATUSES)[number];

export interface Provenance {
  source: "user_statement" | "typed" | "prefill" | "external_party" | "developer_test";
  /** Opaque pointer to evidence (turn ID, document ID). Never raw content. */
  evidenceRef?: string;
}

export interface Candidate {
  candidateId: string;
  value: FieldValue;
  kind: "proposed" | "prefilled";
  provenance: Provenance;
  revision: number;
}

export interface ConfirmedValue {
  value: FieldValue;
  provenance: Provenance;
  revision: number;
}

/**
 * Stored answer. Applicability is computed, never stored here. `status` is
 * about the current step; `confirmed` survives while a correction is pending.
 */
export interface Answer {
  status: AnswerStatus;
  candidate: Candidate | null;
  confirmed: ConfirmedValue | null;
  /** Earlier confirmed values, oldest first. */
  history: ConfirmedValue[];
  /** Why clarification or not_applicable was recorded (stable code or precondition). */
  reason: string | null;
  /**
   * Set when something this answer depends on changed. The value is kept, but
   * must be reaffirmed or replaced before it counts as current again.
   * BRANCH_REACTIVATED matters only once the field applies again.
   */
  recheck?: RecheckReason;
}

export type RecheckReason = "BRANCH_REACTIVATED" | "PRIMARY_PERSON_CHANGED";

// ---------- records and state ----------
export interface FormRecord {
  recordId: string;
  groupId: string;
  parentId: string | null;
  tag: string | null;
  /** Creation order. Used for stable ordering, never as identity. */
  seq: number;
  removed: boolean;
}

/**
 * What the person said about a list. open: more records may follow. complete:
 * there are no more. Read it through Evaluator.collectionComplete, which also
 * checks that the list really is complete.
 */
export type CollectionStatus = "open" | "complete" | "deferred";

export interface FormState {
  formId: string;
  schemaVersion: string;
  revision: number;
  nextSeq: number;
  records: Record<string, FormRecord>;
  answers: Record<string, Answer>;
  collections: Record<string, CollectionStatus>;
}

/** Points at one answer: an application field (recordId null) or a record's field. */
export interface FieldAddress {
  fieldId: string;
  recordId: string | null;
}

export const answerKey = (a: FieldAddress): string => (a.recordId === null ? a.fieldId : `${a.recordId}/${a.fieldId}`);

export function parseAnswerKey(key: string): FieldAddress {
  const i = key.indexOf("/");
  return i < 0 ? { fieldId: key, recordId: null } : { recordId: key.slice(0, i), fieldId: key.slice(i + 1) };
}

export const EMPTY_ANSWER: Answer = { status: "unanswered", candidate: null, confirmed: null, history: [], reason: null };

export function getAnswer(state: FormState, a: FieldAddress): Answer {
  return state.answers[answerKey(a)] ?? EMPTY_ANSWER;
}

export class FormDefinitionError extends Error {
  constructor(public readonly issues: string[]) {
    super(`Invalid form definition:\n- ${issues.join("\n- ")}`);
    this.name = "FormDefinitionError";
  }
}

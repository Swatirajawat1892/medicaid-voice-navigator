import type { FormRegistry } from "./field-registry";
import { validateValue, type ValidationCode } from "./field-validator";
import { activeRecords, type Evaluator } from "./rule-evaluator";
import { type FieldAddress, type FieldDef, type FieldValue, type FormState, getAnswer, type RecheckReason } from "./types";

/** Why a stored answer is not a current valid answer although its value is kept. */
export type ReviewFlag = { code: "INVALID_REFERENCE"; recordIds: string[] } | { code: RecheckReason };

/** Referenced records that were removed, or that the question's printed scope excludes. */
export function invalidReferences(registry: FormRegistry, state: FormState, field: FieldDef, value: FieldValue, evaluator: Evaluator): string[] {
  if (field.dataType !== "record_refs" || !Array.isArray(value)) return [];
  const { refGroup, refWhere } = field.validation;
  const active = new Set(activeRecords(state, refGroup!).map((r) => r.recordId));
  return value.filter((id) => !active.has(id) || (refWhere !== undefined && evaluator.rule(refWhere, id).result === "false"));
}

/** Records that may be chosen for a record_refs field. */
export function referenceChoices(registry: FormRegistry, state: FormState, field: FieldDef, evaluator: Evaluator): string[] {
  const all = activeRecords(state, field.validation.refGroup!).map((r) => r.recordId);
  const bad = invalidReferences(registry, state, field, all, evaluator);
  return all.filter((id) => !bad.includes(id));
}

/** Full check of a stored or new value against the current state. */
export function checkValue(registry: FormRegistry, state: FormState, field: FieldDef, value: FieldValue, evaluator: Evaluator, asOf?: string): ValidationCode | null {
  return validateValue(field, value, { state, ...(asOf ? { asOf } : {}) }) ?? (invalidReferences(registry, state, field, value, evaluator).length ? "REFERENCE_OUT_OF_SCOPE" : null);
}

/** Empty when the answer is current. Never set for a field that does not apply now. */
export function reviewFlags(registry: FormRegistry, state: FormState, at: FieldAddress, evaluator: Evaluator): ReviewFlag[] {
  const a = getAnswer(state, at);
  if (!a.confirmed && a.status !== "not_applicable") return [];
  if (evaluator.field(at) === "not_applicable") return [];
  const bad = a.confirmed ? invalidReferences(registry, state, registry.field(at.fieldId)!, a.confirmed.value, evaluator) : [];
  return [...(bad.length ? [{ code: "INVALID_REFERENCE" as const, recordIds: bad }] : []), ...(a.recheck ? [{ code: a.recheck }] : [])];
}

/** Why a pending value can no longer be confirmed, or null. Date limits need asOf and are checked on confirmation. */
export function pendingProblem(registry: FormRegistry, state: FormState, at: FieldAddress, evaluator: Evaluator): ValidationCode | null {
  const c = getAnswer(state, at).candidate;
  const problem = c && checkValue(registry, state, registry.field(at.fieldId)!, c.value, evaluator);
  return problem === "AS_OF_REQUIRED" ? null : problem;
}

/**
 * The one answer to "what state is this question in", used by the planner,
 * progress, review and any UI.
 */
export const FIELD_STATES = [
  "confirmed", "pending", "needs_review", "needs_clarification", "unanswered", "deferred", "declined", "undetermined", "not_applicable", "manual", "external", "unsupported",
] as const;
export type FieldState = (typeof FIELD_STATES)[number];

export function fieldState(registry: FormRegistry, state: FormState, at: FieldAddress, evaluator: Evaluator): FieldState {
  const f = registry.field(at.fieldId)!;
  const a = getAnswer(state, at);
  const applies = evaluator.field(at);
  if (applies === "not_applicable") return "not_applicable";
  if (applies === "undetermined") return "undetermined";
  if (f.implementation === "manual_only") return "manual";
  if (f.implementation === "external_party") return "external";
  if (f.implementation !== "implemented") return "unsupported";
  if (a.candidate) return pendingProblem(registry, state, at, evaluator) ? "needs_clarification" : "pending";
  if (a.status === "needs_clarification") return "needs_clarification";
  if (reviewFlags(registry, state, at, evaluator).length) return "needs_review";
  if (a.confirmed) return "confirmed";
  return a.status === "not_applicable" || a.status === "deferred" || a.status === "declined" ? a.status : "unanswered";
}

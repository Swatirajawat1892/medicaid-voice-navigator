import { checkValue, reviewFlags } from "./answer-review";
import type { FormRegistry } from "./field-registry";
import type { ValidationCode } from "./field-validator";
import { activeRecords, createEvaluator } from "./rule-evaluator";
import { settle } from "./settle";
import {
  type Answer, answerKey, type Applicability, type Candidate, type FieldAddress, type FieldDef, type FormState, getAnswer, type Provenance,
} from "./types";
import { type NormalizeCode, normalizeValue } from "./value-normalizer";

export type AnswerCode =
  | NormalizeCode | ValidationCode
  | "UNKNOWN_FIELD" | "UNKNOWN_RECORD" | "WRONG_SCOPE" | "FIELD_NOT_APPLICABLE" | "APPLICABILITY_UNDETERMINED" | "MANUAL_ONLY" | "EXTERNAL_PARTY_REQUIRED"
  | "NO_PENDING_VALUE" | "CANDIDATE_MISMATCH" | "HAS_CONFIRMED_VALUE" | "NO_STATED_PRECONDITION" | "NOTHING_TO_REVIEW";

export interface ApplicabilityChange {
  address: FieldAddress;
  from: Applicability;
  to: Applicability;
}
export type AnswerResult =
  | { ok: true; state: FormState; changes: ApplicabilityChange[] }
  | { ok: false; code: AnswerCode; needsClarification: boolean };

const fail = (code: AnswerCode, needsClarification = false): AnswerResult => ({ ok: false, code, needsClarification });

/** Every field instance that exists in this state, in form order then record order. */
export function allAddresses(registry: FormRegistry, state: FormState): FieldAddress[] {
  return registry.form.fields.flatMap((f): FieldAddress[] =>
    f.scope.kind === "application" ? [{ fieldId: f.id, recordId: null }] : activeRecords(state, f.scope.groupId).map((r) => ({ fieldId: f.id, recordId: r.recordId })),
  );
}

/** Which fields became active or inactive (confirmed values only). */
export function applicabilityChanges(registry: FormRegistry, before: FormState, after: FormState): ApplicabilityChange[] {
  const a = createEvaluator(registry, before);
  const b = createEvaluator(registry, after);
  return allAddresses(registry, after)
    .map((address) => ({ address, from: a.field(address), to: b.field(address) }))
    .filter((c) => c.from !== c.to);
}

function locate(registry: FormRegistry, state: FormState, at: FieldAddress): { field: FieldDef; code?: undefined } | { code: AnswerCode } {
  const field = registry.field(at.fieldId);
  if (!field) return { code: "UNKNOWN_FIELD" };
  if (field.scope.kind === "application") return at.recordId === null ? { field } : { code: "WRONG_SCOPE" };
  if (at.recordId === null) return { code: "WRONG_SCOPE" };
  const record = state.records[at.recordId];
  if (!record || !activeRecords(state, record.groupId).some((r) => r.recordId === record.recordId)) return { code: "UNKNOWN_RECORD" };
  return record.groupId === field.scope.groupId ? { field } : { code: "WRONG_SCOPE" };
}

const write = (state: FormState, at: FieldAddress, answer: Answer): FormState => ({
  ...state,
  revision: state.revision + 1,
  answers: { ...state.answers, [answerKey(at)]: answer },
});

/** Guards shared by every operation that would record something for a field. */
function guard(registry: FormRegistry, state: FormState, at: FieldAddress, source?: Provenance["source"]): { field: FieldDef; code?: undefined } | { code: AnswerCode } {
  const found = locate(registry, state, at);
  if (found.code) return found;
  const mode = found.field!.collectionMode;
  if (mode === "manual_only" || mode === "human_signature") return { code: "MANUAL_ONLY" };
  if (mode === "informational") return { code: "NOT_COLLECTABLE" };
  if (mode === "external_party" && source && source !== "external_party" && source !== "developer_test") return { code: "EXTERNAL_PARTY_REQUIRED" };
  return found;
}

/**
 * Records a candidate (proposed or prefilled). Never confirms, and never
 * touches an existing confirmed value. A value that needs clarification is
 * not stored; call requestClarification to record that state.
 */
export function proposeAnswer(
  registry: FormRegistry,
  state: FormState,
  at: FieldAddress,
  raw: unknown,
  opts: { provenance: Provenance; asOf?: string },
): AnswerResult {
  const g = guard(registry, state, at, opts.provenance.source);
  if (g.code) return fail(g.code);
  // While a dependency is open a volunteered value may be proposed, not confirmed.
  if (createEvaluator(registry, state, "preview").field(at) === "not_applicable") return fail("FIELD_NOT_APPLICABLE");
  const n = normalizeValue(g.field!, raw);
  if (!n.ok) return fail(n.code, n.needsClarification);
  const invalid = checkValue(registry, state, g.field!, n.value, createEvaluator(registry, state), opts.asOf);
  if (invalid) return fail(invalid);
  const prev = getAnswer(state, at);
  const kind = opts.provenance.source === "prefill" ? "prefilled" : "proposed";
  const candidate: Candidate = { candidateId: `cand_${String(state.nextSeq).padStart(4, "0")}`, value: n.value, kind, provenance: opts.provenance, revision: state.revision + 1 };
  const next = write({ ...state, nextSeq: state.nextSeq + 1 }, at, { ...prev, status: kind, candidate, reason: null });
  return { ok: true, state: next, changes: [] };
}

/** Applies a change to one answer, then everything that follows from it. */
function commit(registry: FormRegistry, state: FormState, at: FieldAddress, answer: Answer): AnswerResult {
  const next = settle(registry, state, write(state, at, answer), answerKey(at));
  return { ok: true, state: next, changes: applicabilityChanges(registry, state, next) };
}

const superseded = (a: Answer) => (a.confirmed ? [...a.history, a.confirmed] : a.history);

/**
 * Commits exactly the candidate the person was shown. The replaced value moves
 * to history. Everything is checked again against the current state, because a
 * value can become invalid after it was proposed (a referenced person was
 * removed, the branch closed, the date passed). When it is refused, nothing
 * changes: an earlier confirmed value stays in force.
 */
export function confirmAnswer(registry: FormRegistry, state: FormState, at: FieldAddress, candidateId: string, opts: { asOf?: string } = {}): AnswerResult {
  const prev = getAnswer(state, at);
  const g = guard(registry, state, at, prev.candidate?.provenance.source);
  if (g.code) return fail(g.code);
  if (!prev.candidate) return fail("NO_PENDING_VALUE");
  if (prev.candidate.candidateId !== candidateId) return fail("CANDIDATE_MISMATCH");
  const evaluator = createEvaluator(registry, state);
  const applies = evaluator.field(at);
  if (applies === "not_applicable") return fail("FIELD_NOT_APPLICABLE");
  if (applies === "undetermined") return fail("APPLICABILITY_UNDETERMINED");
  const invalid = checkValue(registry, state, g.field!, prev.candidate.value, evaluator, opts.asOf);
  if (invalid) return fail(invalid);
  return commit(registry, state, at, {
    status: "confirmed",
    candidate: null,
    confirmed: { value: prev.candidate.value, provenance: prev.candidate.provenance, revision: state.revision + 1 },
    history: superseded(prev),
    reason: null,
  });
}

/**
 * The person looked at a kept answer that was flagged for review and says it
 * is still right. The same checks as for a new confirmation apply, so an
 * answer that refers to a removed person cannot be kept this way.
 */
export function reaffirmAnswer(registry: FormRegistry, state: FormState, at: FieldAddress, opts: { asOf?: string } = {}): AnswerResult {
  const prev = getAnswer(state, at);
  const g = guard(registry, state, at, prev.confirmed?.provenance.source);
  if (g.code) return fail(g.code);
  const evaluator = createEvaluator(registry, state);
  const applies = evaluator.field(at);
  if (applies === "undetermined") return fail("APPLICABILITY_UNDETERMINED");
  if (!reviewFlags(registry, state, at, evaluator).length) return fail("NOTHING_TO_REVIEW");
  const invalid = prev.confirmed && checkValue(registry, state, g.field!, prev.confirmed.value, evaluator, opts.asOf);
  if (invalid) return fail(invalid);
  return commit(registry, state, at, {
    status: prev.confirmed ? "confirmed" : prev.status,
    candidate: null,
    confirmed: prev.confirmed && { ...prev.confirmed, revision: state.revision + 1 },
    history: prev.history,
    reason: prev.confirmed ? null : prev.reason,
  });
}

/** Drops the pending value; an earlier confirmed value stays in force. */
export function rejectCandidate(registry: FormRegistry, state: FormState, at: FieldAddress): AnswerResult {
  const g = guard(registry, state, at);
  if (g.code) return fail(g.code);
  const prev = getAnswer(state, at);
  if (!prev.candidate) return fail("NO_PENDING_VALUE");
  return { ok: true, state: write(state, at, { ...prev, status: prev.confirmed ? "confirmed" : "unanswered", candidate: null }), changes: [] };
}

/** The person will answer later ("I don't know") or does not want to answer. Neither is ever a value. */
export function setAside(registry: FormRegistry, state: FormState, at: FieldAddress, as: "deferred" | "declined"): AnswerResult {
  const g = guard(registry, state, at);
  if (g.code) return fail(g.code);
  const prev = getAnswer(state, at);
  const evaluator = createEvaluator(registry, state);
  if (evaluator.field(at) === "not_applicable") return fail("FIELD_NOT_APPLICABLE");
  // A current answer is never discarded this way; one that needs review may be.
  if (prev.confirmed && !reviewFlags(registry, state, at, evaluator).length) return fail("HAS_CONFIRMED_VALUE");
  return commit(registry, state, at, { status: as, candidate: null, confirmed: null, history: superseded(prev), reason: null });
}

/** Records that the last input was ambiguous. Any confirmed value stays in force. */
export function requestClarification(registry: FormRegistry, state: FormState, at: FieldAddress, reason: string): AnswerResult {
  const g = guard(registry, state, at);
  if (g.code) return fail(g.code);
  return { ok: true, state: write(state, at, { ...getAnswer(state, at), status: "needs_clarification", candidate: null, reason }), changes: [] };
}

/**
 * The person says the question's printed precondition does not hold for them
 * ("If you live with at least one child under 19…"). Only for such questions;
 * every other not_applicable result is computed from rules.
 */
export function markNotApplicable(registry: FormRegistry, state: FormState, at: FieldAddress): AnswerResult {
  const g = guard(registry, state, at);
  if (g.code) return fail(g.code);
  if (!g.field!.statedPrecondition) return fail("NO_STATED_PRECONDITION");
  if (createEvaluator(registry, state).field(at) === "not_applicable") return fail("FIELD_NOT_APPLICABLE");
  return commit(registry, state, at, { status: "not_applicable", candidate: null, confirmed: null, history: superseded(getAnswer(state, at)), reason: g.field!.statedPrecondition });
}

import { collectionIssues } from "./collections";
import type { FormRegistry } from "./field-registry";
import { activeRecords, createEvaluator } from "./rule-evaluator";
import { settle } from "./settle";
import type { CollectionStatus, FormRecord, FormState } from "./types";

export type RecordCode = "UNKNOWN_GROUP" | "UNKNOWN_RECORD" | "PARENT_REQUIRED" | "PARENT_NOT_ALLOWED" | "WRONG_PARENT" | "INVALID_TAG" | "TAG_IN_USE" | "NOT_APPLICABLE" | "TOO_FEW_RECORDS" | "MISSING_REQUIRED_TAG" | "DUPLICATE_TAG" | "UNCOVERED_OPTIONS";
export type RecordResult = { ok: true; state: FormState; recordId: string } | { ok: false; code: RecordCode };

export function createFormState(registry: FormRegistry): FormState {
  return { formId: registry.form.formId, schemaVersion: registry.form.schemaVersion, revision: 0, nextSeq: 1, records: {}, answers: {}, collections: {} };
}

/**
 * Adds a record. The ID comes from a counter that is never reused, so it stays
 * valid when other records are removed or renamed; it is not a position.
 * Adding a record reopens the list: "no more" must be said again.
 */
export function addRecord(registry: FormRegistry, state: FormState, input: { groupId: string; parentId?: string | null; tag?: string }): RecordResult {
  const g = registry.group(input.groupId);
  if (!g) return { ok: false, code: "UNKNOWN_GROUP" };
  const parentId = input.parentId ?? null;
  if (g.parent) {
    if (parentId === null) return { ok: false, code: "PARENT_REQUIRED" };
    const parent = state.records[parentId];
    if (!parent || parent.removed) return { ok: false, code: "UNKNOWN_RECORD" };
    if (parent.groupId !== g.parent) return { ok: false, code: "WRONG_PARENT" };
  } else if (parentId !== null) return { ok: false, code: "PARENT_NOT_ALLOWED" };
  const tag = input.tag ?? null;
  if (g.tags ? tag === null || !g.tags.includes(tag) : tag !== null) return { ok: false, code: "INVALID_TAG" };
  if (tag && g.uniqueTags?.includes(tag) && activeRecords(state, g.id).some((r) => r.tag === tag)) return { ok: false, code: "TAG_IN_USE" };
  if (createEvaluator(registry, state).newRecord(g.id, parentId) === "not_applicable") return { ok: false, code: "NOT_APPLICABLE" };

  const recordId = `${g.idPrefix}_${String(state.nextSeq).padStart(4, "0")}`;
  const record: FormRecord = { recordId, groupId: g.id, parentId, tag, seq: state.nextSeq, removed: false };
  const next: FormState = { ...state, revision: state.revision + 1, nextSeq: state.nextSeq + 1, records: { ...state.records, [recordId]: record }, collections: { ...state.collections, [g.id]: "open" } };
  return { ok: true, recordId, state: settle(registry, state, next) };
}

/**
 * Soft delete: the record and its answers (and its children) become inactive
 * but are kept. Lists that are no longer complete reopen, and answers that
 * point at the record are flagged for review (see removalImpact for a preview).
 */
export function removeRecord(registry: FormRegistry, state: FormState, recordId: string): RecordResult {
  const r = state.records[recordId];
  if (!r || r.removed) return { ok: false, code: "UNKNOWN_RECORD" };
  const next: FormState = { ...state, revision: state.revision + 1, records: { ...state.records, [recordId]: { ...r, removed: true } } };
  return { ok: true, recordId, state: settle(registry, state, next) };
}

export function setCollection(registry: FormRegistry, state: FormState, groupId: string, status: CollectionStatus): { ok: true; state: FormState } | { ok: false; code: RecordCode } {
  const g = registry.group(groupId);
  if (!g) return { ok: false, code: "UNKNOWN_GROUP" };
  const evaluator = createEvaluator(registry, state);
  if (evaluator.group(groupId) === "not_applicable") return { ok: false, code: "NOT_APPLICABLE" };
  const issue = status === "complete" ? collectionIssues(registry, state, groupId, evaluator)[0] : undefined;
  if (issue) return { ok: false, code: issue.code };
  const next: FormState = { ...state, revision: state.revision + 1, collections: { ...state.collections, [groupId]: status } };
  return { ok: true, state: settle(registry, state, next) };
}

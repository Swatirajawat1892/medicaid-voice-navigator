import type { FormRegistry } from "./field-registry";
import { activeRecords, createEvaluator, type Evaluator } from "./rule-evaluator";
import { type FieldAddress, type FormState, getAnswer } from "./types";

/** Place in the list for display ("Person 2"): the primary person first, then creation order. Never an identity. */
export function recordNumber(registry: FormRegistry, state: FormState, recordId: string): number {
  const r = state.records[recordId];
  if (!r) return 0;
  const primaryTag = registry.form.parties?.people.primaryTag;
  const list = activeRecords(state, r.groupId);
  return [...list.filter((x) => x.tag === primaryTag && primaryTag), ...list.filter((x) => x.tag !== primaryTag || !primaryTag)].findIndex((x) => x.recordId === recordId) + 1;
}

const isPrimary = (registry: FormRegistry, state: FormState, recordId: string) => {
  const p = registry.form.parties?.people;
  const r = state.records[recordId];
  return !!p && !!r && r.groupId === p.group && r.tag === p.primaryTag;
};

function ownName(registry: FormRegistry, state: FormState, recordId: string): string | null {
  const r = state.records[recordId]!;
  const f = registry.groupFields(r.groupId).find((x) => x.dataType === "person_name");
  const a = f && getAnswer(state, { fieldId: f.id, recordId });
  const name = a?.confirmed?.value ?? a?.candidate?.value;
  return typeof name === "string" ? name : null;
}

/**
 * First name if known, confirmed before pending; otherwise a neutral phrase.
 * Two active people with the same first name are told apart by their place.
 */
export function recordLabel(registry: FormRegistry, state: FormState, recordId: string): string {
  const r = state.records[recordId];
  if (!r) return recordId;
  const name = ownName(registry, state, recordId);
  if (name !== null) {
    const twin = !r.removed && activeRecords(state, r.groupId).some((x) => x.recordId !== recordId && ownName(registry, state, x.recordId)?.toLowerCase() === name.toLowerCase());
    return twin ? `${name} (Person ${recordNumber(registry, state, recordId)})` : name;
  }
  if (r.parentId && !registry.groupFields(r.groupId).some((f) => f.dataType === "person_name")) return recordLabel(registry, state, r.parentId);
  return isPrimary(registry, state, recordId) ? registry.form.parties!.people.primaryLabel : "this person";
}

/**
 * The question, worded for whoever is answering. "You" is used only when the
 * confirmed parties say the person answering is the person the answer is
 * about. Until that is known, or when somebody else is answering, the wording
 * names the person instead.
 */
export function questionText(registry: FormRegistry, state: FormState, at: FieldAddress, evaluator: Evaluator = createEvaluator(registry, state)): string {
  const q = registry.field(at.fieldId)!.question;
  const parties = registry.form.parties;
  const primaryAnswers = !!parties && evaluator.rule(parties.people.selfWhen, null).result === "true";
  if (at.recordId === null) {
    if (q.self && parties && evaluator.rule(parties.contact.selfWhen, null).result === "true") return q.self;
    const a = parties && getAnswer(state, { fieldId: parties.contact.nameField, recordId: null });
    const name = a?.confirmed?.value ?? a?.candidate?.value;
    return q.default.replaceAll("{name}", typeof name === "string" ? name : (parties?.contact.fallback ?? "this person"));
  }
  let root = state.records[at.recordId];
  while (root?.parentId) root = state.records[root.parentId];
  if (q.self && primaryAnswers && root && isPrimary(registry, state, root.recordId)) return q.self;
  const primary = parties && activeRecords(state, parties.people.group).find((r) => r.tag === parties.people.primaryTag);
  return q.default
    .replaceAll("{name}", recordLabel(registry, state, at.recordId))
    .replaceAll("{primary}", primaryAnswers ? "you" : primary ? recordLabel(registry, state, primary.recordId) : (parties?.people.primaryLabel ?? "the first person"));
}

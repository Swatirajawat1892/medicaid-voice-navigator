import type { FormRegistry } from "./field-registry";
import { activeRecords, createEvaluator, type Evaluator } from "./rule-evaluator";
import { type FieldAddress, type FormState, getAnswer, type GroupDef } from "./types";

export type PlanItem =
  /** Ask the question (again, if the last answer was ambiguous). */
  | { kind: "answer"; section: string; address: FieldAddress; text: string; needsClarification: boolean }
  /** A value is pending: read it back and ask for confirmation. */
  | { kind: "confirm"; section: string; address: FieldAddress; text: string; candidateId: string }
  /** The form needs a record that does not exist yet. */
  | { kind: "add_record"; section: string; groupId: string; text: string; missingOptions: string[] }
  /** All known records are done: ask whether there are more. */
  | { kind: "more_records"; section: string; groupId: string; text: string };

/** First name if known, confirmed before pending. Falls back to a neutral phrase. */
export function recordLabel(registry: FormRegistry, state: FormState, recordId: string): string {
  const r = state.records[recordId];
  if (!r) return recordId;
  const nameField = registry.groupFields(r.groupId).find((f) => f.dataType === "person_name");
  const a = nameField && getAnswer(state, { fieldId: nameField.id, recordId });
  const name = a?.confirmed?.value ?? a?.candidate?.value;
  if (typeof name === "string") return name;
  return r.parentId && !nameField ? recordLabel(registry, state, r.parentId) : "this person";
}

export function questionText(registry: FormRegistry, state: FormState, at: FieldAddress): string {
  const q = registry.field(at.fieldId)!.question;
  if (at.recordId === null) return q.default;
  // "self" wording for the record tagged as the person the form calls SELF, and anything that belongs to them.
  let root = state.records[at.recordId];
  while (root?.parentId) root = state.records[root.parentId];
  const unique = root && registry.group(root.groupId)?.uniqueTags;
  if (q.self && root?.tag && unique?.includes(root.tag)) return q.self;
  return q.default.replaceAll("{name}", recordLabel(registry, state, at.recordId));
}

/** Options chosen in the form that still have no record. */
export function uncoveredOptions(registry: FormRegistry, state: FormState, g: GroupDef, evaluator: Evaluator): string[] {
  const c = g.coversSelection;
  if (!c || evaluator.group(g.id) !== "applicable") return [];
  const selected = getAnswer(state, { fieldId: c.field, recordId: null }).confirmed?.value;
  if (!Array.isArray(selected)) return [];
  const have = new Set(
    activeRecords(state, g.id).map((r) => {
      const a = getAnswer(state, { fieldId: c.recordField, recordId: r.recordId });
      return a.confirmed?.value ?? a.candidate?.value;
    }),
  );
  return selected.filter((o) => !c.ignore.includes(o) && !have.has(o));
}

/**
 * Every open item in form order; the first is the current question. Order
 * comes only from the form definition and record creation order, so equal
 * states always give equal plans. Deferred and declined answers are not asked
 * again here; undetermined fields wait for their dependency.
 */
export function planQuestions(registry: FormRegistry, state: FormState): PlanItem[] {
  const evaluator = createEvaluator(registry, state);
  const items: PlanItem[] = [];

  const visit = (section: string, at: FieldAddress) => {
    const f = registry.field(at.fieldId)!;
    if (f.implementation !== "implemented" || evaluator.field(at) !== "applicable") return;
    const a = getAnswer(state, at);
    const text = questionText(registry, state, at);
    if (a.candidate) items.push({ kind: "confirm", section, address: at, text, candidateId: a.candidate.candidateId });
    else if (a.status === "unanswered" || a.status === "needs_clarification") items.push({ kind: "answer", section, address: at, text, needsClarification: a.status === "needs_clarification" });
  };

  for (const section of registry.sections.all) {
    if (evaluator.section(section.id) !== "applicable") continue;
    const doneGroups = new Set<string>();
    for (const f of registry.form.fields) {
      if (f.section !== section.id) continue;
      if (f.scope.kind === "application") {
        visit(section.id, { fieldId: f.id, recordId: null });
        continue;
      }
      const g = registry.group(f.scope.groupId)!;
      if (doneGroups.has(g.id)) continue;
      doneGroups.add(g.id);
      if (g.implementation !== "implemented" || evaluator.group(g.id) !== "applicable") continue;
      const records = activeRecords(state, g.id).filter((r) => evaluator.record(r.recordId) === "applicable");
      for (const r of records) for (const gf of registry.groupFields(g.id)) visit(section.id, { fieldId: gf.id, recordId: r.recordId });
      const missing = uncoveredOptions(registry, state, g, evaluator);
      if (records.length < g.minRecords || missing.length > 0) {
        if (state.collections[g.id] !== "deferred") items.push({ kind: "add_record", section: section.id, groupId: g.id, text: `Add ${g.itemLabel}.`, missingOptions: missing });
      } else if ((state.collections[g.id] ?? "open") === "open") {
        items.push({ kind: "more_records", section: section.id, groupId: g.id, text: g.morePrompt });
      }
    }
  }
  return items;
}

export function nextQuestion(registry: FormRegistry, state: FormState): PlanItem | null {
  return planQuestions(registry, state)[0] ?? null;
}

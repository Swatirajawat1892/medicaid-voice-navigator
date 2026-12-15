import { fieldState, pendingProblem, type ReviewFlag, reviewFlags } from "./answer-review";
import { collectionIssues } from "./collections";
import type { FormRegistry } from "./field-registry";
import type { ValidationCode } from "./field-validator";
import { activeRecords, createEvaluator } from "./rule-evaluator";
import { type FieldAddress, type FormState, getAnswer } from "./types";
import { questionText } from "./wording";

export type PlanItem =
  /** Ask the question (again, if the last answer was ambiguous or its pending value became invalid). */
  | { kind: "answer"; section: string; address: FieldAddress; text: string; needsClarification: boolean; problem?: ValidationCode }
  /** A value is pending: read it back and ask for confirmation. */
  | { kind: "confirm"; section: string; address: FieldAddress; text: string; candidateId: string }
  /** A kept answer may be out of date: ask whether it is still right. */
  | { kind: "review"; section: string; address: FieldAddress; text: string; flags: ReviewFlag[] }
  /** The form needs a record that does not exist yet. `tag`: it must be this one. */
  | { kind: "add_record"; section: string; groupId: string; text: string; tag: string | null; missingOptions: string[] }
  /** All known records are done: ask whether there are more. */
  | { kind: "more_records"; section: string; groupId: string; text: string };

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
    const text = () => questionText(registry, state, at, evaluator);
    const a = getAnswer(state, at);
    switch (fieldState(registry, state, at, evaluator)) {
      case "pending":
        items.push({ kind: "confirm", section, address: at, text: text(), candidateId: a.candidate!.candidateId });
        return;
      case "needs_review":
        items.push({ kind: "review", section, address: at, text: text(), flags: reviewFlags(registry, state, at, evaluator) });
        return;
      case "unanswered": case "needs_clarification": {
        const problem = pendingProblem(registry, state, at, evaluator);
        items.push({ kind: "answer", section, address: at, text: text(), needsClarification: a.status === "needs_clarification" || problem !== null, ...(problem ? { problem } : {}) });
      }
    }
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
      const issues = collectionIssues(registry, state, g.id, evaluator);
      const later = state.collections[g.id] === "deferred";
      const add = (tag: string | null, missingOptions: string[]) => {
        const p = registry.form.parties?.people;
        const what = tag && p?.group === g.id && p.primaryTag === tag ? p.primaryLabel : g.itemLabel;
        items.push({ kind: "add_record", section: section.id, groupId: g.id, text: `Add ${what}.`, tag, missingOptions });
      };
      // A missing required record comes first: other answers are relative to it.
      const missingTag = issues.find((i) => i.code === "MISSING_REQUIRED_TAG");
      if (missingTag && !later) add(missingTag.tag, []);
      for (const r of activeRecords(state, g.id)) {
        if (evaluator.record(r.recordId) === "applicable") for (const gf of registry.groupFields(g.id)) visit(section.id, { fieldId: gf.id, recordId: r.recordId });
      }
      if (later || missingTag) continue;
      const uncovered = issues.find((i) => i.code === "UNCOVERED_OPTIONS");
      if (issues.length) add(null, uncovered?.options ?? []);
      else if (!evaluator.collectionComplete(g.id)) items.push({ kind: "more_records", section: section.id, groupId: g.id, text: g.morePrompt });
    }
  }
  return items;
}

export function nextQuestion(registry: FormRegistry, state: FormState): PlanItem | null {
  return planQuestions(registry, state)[0] ?? null;
}

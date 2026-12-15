import type { FormRegistry } from "./field-registry";
import { activeRecords, type Evaluator } from "./rule-evaluator";
import { type FormState, getAnswer } from "./types";

/** Why a collection cannot be complete yet, whatever the person said about it. */
export type CollectionIssue =
  | { code: "MISSING_REQUIRED_TAG"; tag: string }
  | { code: "DUPLICATE_TAG"; tag: string }
  | { code: "TOO_FEW_RECORDS"; minimum: number; have: number }
  /** Options chosen in the form that have no record with the same confirmed value. */
  | { code: "UNCOVERED_OPTIONS"; options: string[] };

/**
 * The one definition of collection completeness, used when a list is closed,
 * by rules, by the planner and by progress. Only active, applicable records
 * and confirmed values count.
 */
export function collectionIssues(registry: FormRegistry, state: FormState, groupId: string, evaluator: Evaluator): CollectionIssue[] {
  const g = registry.group(groupId)!;
  if (evaluator.group(groupId) === "not_applicable") return [];
  const records = activeRecords(state, groupId).filter((r) => evaluator.record(r.recordId) !== "not_applicable");
  const issues: CollectionIssue[] = [];
  for (const tag of g.requiredTags ?? []) if (!records.some((r) => r.tag === tag)) issues.push({ code: "MISSING_REQUIRED_TAG", tag });
  for (const tag of g.uniqueTags ?? []) if (records.filter((r) => r.tag === tag).length > 1) issues.push({ code: "DUPLICATE_TAG", tag });
  if (records.length < g.minRecords) issues.push({ code: "TOO_FEW_RECORDS", minimum: g.minRecords, have: records.length });
  const c = g.coversSelection;
  const selected = c && getAnswer(state, { fieldId: c.field, recordId: null }).confirmed?.value;
  if (c && Array.isArray(selected)) {
    const have = new Set(records.map((r) => getAnswer(state, { fieldId: c.recordField, recordId: r.recordId }).confirmed?.value));
    const options = selected.filter((o) => !c.ignore.includes(o) && !have.has(o));
    if (options.length) issues.push({ code: "UNCOVERED_OPTIONS", options });
  }
  return issues;
}

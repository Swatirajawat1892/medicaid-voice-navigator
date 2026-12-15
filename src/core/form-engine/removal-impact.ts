import { invalidReferences, reviewFlags } from "./answer-review";
import type { FormRegistry } from "./field-registry";
import { removeRecord } from "./repeatable-groups";
import { createEvaluator } from "./rule-evaluator";
import { type FieldAddress, type FormState, parseAnswerKey } from "./types";

/** What removing a record would do. Computed by removing it from a copy, so it cannot differ from the real result. */
export interface RemovalImpact {
  /** Records that go with it, such as a person's jobs. */
  records: string[];
  /** Answers on those records that stop being current. They are kept, not deleted. */
  confirmedAnswers: number;
  pendingAnswers: number;
  /** Answers elsewhere that point at a removed record. */
  references: { address: FieldAddress; state: "confirmed" | "pending" }[];
  /** Answers elsewhere that will need another look. Includes confirmed references. */
  needReview: FieldAddress[];
  /** Lists that were finished and will have to be completed again. */
  reopenedLists: string[];
}

export function removalImpact(registry: FormRegistry, state: FormState, recordId: string): RemovalImpact | null {
  const r = removeRecord(registry, state, recordId);
  if (!r.ok) return null;
  const inside = (id: string | null): boolean => id !== null && (id === recordId || inside(state.records[id]?.parentId ?? null));
  const before = createEvaluator(registry, state);
  const after = createEvaluator(registry, r.state);
  const out: RemovalImpact = {
    records: Object.values(state.records).filter((x) => x.recordId !== recordId && !x.removed && inside(x.recordId)).map((x) => x.recordId),
    confirmedAnswers: 0, pendingAnswers: 0, references: [], needReview: [],
    reopenedLists: Object.keys(state.collections).filter((g) => before.collectionComplete(g) && after.group(g) !== "not_applicable" && !after.collectionComplete(g)),
  };
  for (const key of Object.keys(state.answers).sort()) {
    const at = parseAnswerKey(key);
    const a = state.answers[key]!;
    const field = registry.field(at.fieldId);
    if (!field || (at.recordId !== null && before.record(at.recordId) === "not_applicable")) continue;
    if (inside(at.recordId)) {
      if (a.confirmed) out.confirmedAnswers++;
      if (a.candidate) out.pendingAnswers++;
      continue;
    }
    const breaks = (v: typeof a.confirmed | typeof a.candidate) => !!v && Array.isArray(v.value) && invalidReferences(registry, r.state, field, v.value, after).some((id) => inside(id));
    if (breaks(a.confirmed)) out.references.push({ address: at, state: "confirmed" });
    if (breaks(a.candidate)) out.references.push({ address: at, state: "pending" });
    if (reviewFlags(registry, r.state, at, after).length && !reviewFlags(registry, state, at, before).length) out.needReview.push(at);
  }
  return out;
}

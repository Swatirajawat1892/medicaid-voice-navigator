import { invalidReferences } from "./answer-review";
import { collectionIssues } from "./collections";
import type { FormRegistry } from "./field-registry";
import type { Rule, RuleScalar } from "./rule-types";
import { type Applicability, type FieldAddress, type FieldValue, type FormRecord, type FormState, getAnswer } from "./types";

/** confirmed: what the form commits to. preview: pending candidates are read too. */
export type EvaluationMode = "confirmed" | "preview";
export type Truth = "true" | "false" | "unknown";

/**
 * DEVELOPER ONLY. `detail` contains answer values and `result` can reveal them,
 * so full traces are for inspecting synthetic data. Anything else uses
 * projectTrace (trace-projection.ts).
 */
export interface TraceNode {
  op: string;
  detail: string;
  result: Truth;
  /** What was read, without its value. */
  reads?: { fieldId: string; state: Read["kind"] } | { groupId: string };
  children: TraceNode[];
}

export interface Evaluator {
  mode: EvaluationMode;
  section(sectionId: string): Applicability;
  /** Whether the collection applies at all. */
  group(groupId: string): Applicability;
  /** Whether one record applies (active, its collection and all ancestors apply). */
  record(recordId: string): Applicability;
  /** Whether a new record could be added under this parent. */
  newRecord(groupId: string, parentId: string | null): Applicability;
  /** The person said there are no more, and nothing contradicts it. */
  collectionComplete(groupId: string): boolean;
  field(address: FieldAddress): Applicability;
  /** Evaluates any rule from a record's point of view, with a trace. */
  rule(rule: Rule, recordId: string | null): TraceNode;
  /** Full explanation of one field's applicability. */
  explain(address: FieldAddress): { applicability: Applicability; trace: TraceNode[] };
}

type Read =
  | { kind: "value"; value: FieldValue }
  /** The field does not apply, so it can never satisfy a comparison. */
  | { kind: "inapplicable" }
  | { kind: "declined" }
  | { kind: "unknown" };

const toTruth = (b: boolean): Truth => (b ? "true" : "false");
const toApplicability = (t: Truth): Applicability => (t === "true" ? "applicable" : t === "false" ? "not_applicable" : "undetermined");
const fromApplicability = (a: Applicability): Truth => (a === "applicable" ? "true" : a === "not_applicable" ? "false" : "unknown");
const all = (xs: Truth[]): Truth => (xs.includes("false") ? "false" : xs.includes("unknown") ? "unknown" : "true");
const any = (xs: Truth[]): Truth => (xs.includes("true") ? "true" : xs.includes("unknown") ? "unknown" : "false");

/** Active records of a group in creation order. */
export function activeRecords(state: FormState, groupId: string): FormRecord[] {
  const isActive = (r: FormRecord | undefined): boolean => !!r && !r.removed && (r.parentId === null || isActive(state.records[r.parentId]));
  return Object.values(state.records)
    .filter((r) => r.groupId === groupId && isActive(r))
    .sort((a, b) => a.seq - b.seq);
}

/** The record itself or its nearest ancestor in `groupId`. */
export function recordInGroup(state: FormState, recordId: string | null, groupId: string): FormRecord | null {
  for (let r = recordId === null ? undefined : state.records[recordId]; r; r = r.parentId === null ? undefined : state.records[r.parentId]) {
    if (r.groupId === groupId) return r;
  }
  return null;
}

/** Pure, memoized view of one state. Create a new evaluator for every new state. */
export function createEvaluator(registry: FormRegistry, state: FormState, mode: EvaluationMode = "confirmed"): Evaluator {
  const memo = new Map<string, Applicability>();
  const complete = new Map<string, boolean>();
  const cached = (key: string, compute: () => Applicability): Applicability => {
    const hit = memo.get(key);
    if (hit) return hit;
    const value = compute();
    memo.set(key, value);
    return value;
  };

  const leaf = (op: string, detail: string, result: Truth): TraceNode => ({ op, detail, result, children: [] });

  /** Resolves where a referenced field lives, seen from the context record. */
  const locate = (fieldId: string, ctx: string | null): FieldAddress | null => {
    const def = registry.field(fieldId);
    if (!def) return null;
    if (def.scope.kind === "application") return { fieldId, recordId: null };
    const rec = recordInGroup(state, ctx, def.scope.groupId);
    return rec ? { fieldId, recordId: rec.recordId } : null;
  };

  const read = (fieldId: string, ctx: string | null): Read => {
    const at = locate(fieldId, ctx);
    if (!at) return { kind: "unknown" };
    const applies = self.field(at);
    if (applies === "not_applicable") return { kind: "inapplicable" };
    if (applies === "undetermined") return { kind: "unknown" };
    const a = getAnswer(state, at);
    // Relative to a person who was replaced: not current until reviewed. A
    // reactivated branch keeps reading its values, so follow-ups stay visible
    // for review; none of them counts as confirmed (see fieldState).
    if (a.recheck === "PRIMARY_PERSON_CHANGED" && !(mode === "preview" && a.candidate)) return { kind: "unknown" };
    if (a.status === "not_applicable") return { kind: "inapplicable" };
    if (mode === "preview" && a.candidate) return { kind: "value", value: a.candidate.value };
    if (a.confirmed) return invalidReferences(registry, state, registry.field(fieldId)!, a.confirmed.value, self).length ? { kind: "unknown" } : { kind: "value", value: a.confirmed.value };
    return a.status === "declined" ? { kind: "declined" } : { kind: "unknown" };
  };

  const show = (r: Read) => (r.kind === "value" ? JSON.stringify(r.value) : r.kind);
  const compare = (op: string, fieldId: string, ctx: string | null, expected: string, test: (v: FieldValue) => boolean): TraceNode => {
    const r = read(fieldId, ctx);
    const result: Truth = r.kind === "value" ? toTruth(test(r.value)) : r.kind === "inapplicable" ? "false" : "unknown";
    return { ...leaf(op, `${fieldId} ${expected} (is ${show(r)})`, result), reads: { fieldId, state: r.kind } };
  };
  const same = (v: FieldValue, x: RuleScalar) => v === x;
  const has = (v: FieldValue, xs: string[]) => Array.isArray(v) && xs.some((x) => v.includes(x));

  const evaluate = (rule: Rule, ctx: string | null): TraceNode => {
    switch (rule.op) {
      case "always":
        return leaf("always", "no condition", "true");
      case "eq":
        return compare("eq", rule.field, ctx, `= ${JSON.stringify(rule.value)}`, (v) => same(v, rule.value));
      case "neq":
        return compare("neq", rule.field, ctx, `≠ ${JSON.stringify(rule.value)}`, (v) => !same(v, rule.value));
      case "contains":
        return compare("contains", rule.field, ctx, `contains "${rule.value}"`, (v) => has(v, [rule.value]));
      case "containsAny":
        return compare("containsAny", rule.field, ctx, `contains any of ${rule.values.join(", ")}`, (v) => has(v, rule.values));
      case "exists": {
        const r = read(rule.field, ctx);
        return { ...leaf("exists", `${rule.field} has a value (is ${show(r)})`, r.kind === "value" ? "true" : r.kind === "unknown" ? "unknown" : "false"), reads: { fieldId: rule.field, state: r.kind } };
      }
      case "and": case "or": {
        const children = rule.rules.map((r) => evaluate(r, ctx));
        const combine = rule.op === "and" ? all : any;
        return { op: rule.op, detail: rule.op === "and" ? "all of" : "any of", result: combine(children.map((c) => c.result)), children };
      }
      case "not": {
        const child = evaluate(rule.rule, ctx);
        return { op: "not", detail: "not", result: child.result === "unknown" ? "unknown" : toTruth(child.result === "false"), children: [child] };
      }
      case "recordTag": {
        const rec = recordInGroup(state, ctx, rule.group);
        return { ...leaf("recordTag", `${rule.group} is ${rule.tag} (is ${rec?.tag ?? "untagged"})`, rec ? toTruth(rec.tag === rule.tag) : "unknown"), reads: { groupId: rule.group } };
      }
      case "anyRecord": case "allRecords": {
        const applies = self.group(rule.group);
        if (applies !== "applicable") {
          // No such collection: nothing matches "any", and "all" is not satisfied by absence.
          return { ...leaf(rule.op, `${rule.group} is ${applies}`, applies === "not_applicable" ? "false" : "unknown"), reads: { groupId: rule.group } };
        }
        const open = !self.collectionComplete(rule.group);
        const children = activeRecords(state, rule.group)
          .filter((r) => self.record(r.recordId) !== "not_applicable")
          .map((r) => {
            const t = evaluate(rule.where, r.recordId);
            return { ...t, detail: `${r.recordId}: ${t.detail}`, result: all([fromApplicability(self.record(r.recordId)), t.result]) };
          });
        const results = children.map((c) => c.result);
        // An open collection may still gain a deciding record.
        const result = rule.op === "anyRecord" ? any([...results, ...(open ? (["unknown"] as const) : [])]) : all([...results, ...(open ? (["unknown"] as const) : [])]);
        return { op: rule.op, detail: `${rule.op === "anyRecord" ? "any" : "every"} ${rule.group} record (${children.length}${open ? ", list still open" : ""})`, result, children, reads: { groupId: rule.group } };
      }
      case "countAtLeast": {
        const applies = self.group(rule.group);
        const n = applies === "not_applicable" ? 0 : activeRecords(state, rule.group).length;
        const open = applies !== "not_applicable" && !self.collectionComplete(rule.group);
        return { ...leaf("countAtLeast", `${rule.group} has at least ${rule.count} (has ${n}${open ? ", list still open" : ""})`, n >= rule.count ? "true" : open ? "unknown" : "false"), reads: { groupId: rule.group } };
      }
    }
  };

  const combine = (...xs: Applicability[]): Applicability => toApplicability(all(xs.map(fromApplicability)));

  const self: Evaluator = {
    mode,
    section: (id) => cached(`s:${id}`, () => toApplicability(evaluate(registry.sections.get(id)!.applicability, null).result)),
    group: (id) =>
      cached(`g:${id}`, () => {
        const g = registry.group(id)!;
        return combine(self.section(g.section), toApplicability(evaluate(g.applicability, null).result), g.parent ? self.group(g.parent) : "applicable");
      }),
    newRecord: (groupId, parentId) => {
      const g = registry.group(groupId)!;
      return combine(self.group(groupId), parentId ? self.record(parentId) : "applicable", g.recordApplicability ? toApplicability(evaluate(g.recordApplicability, parentId).result) : "applicable");
    },
    record: (id) =>
      cached(`r:${id}`, () => {
        const r = state.records[id];
        return !r || r.removed ? "not_applicable" : self.newRecord(r.groupId, r.parentId);
      }),
    collectionComplete: (id) => {
      const hit = complete.get(id);
      if (hit !== undefined) return hit;
      const value = state.collections[id] === "complete" && collectionIssues(registry, state, id, self).length === 0;
      complete.set(id, value);
      return value;
    },
    field: (a) =>
      cached(`f:${a.recordId ?? ""}/${a.fieldId}`, () => {
        const f = registry.field(a.fieldId);
        if (!f) return "not_applicable";
        return combine(self.section(f.section), a.recordId === null ? "applicable" : self.record(a.recordId), toApplicability(evaluate(f.applicability, a.recordId).result));
      }),
    rule: evaluate,
    explain: (a) => {
      const f = registry.field(a.fieldId)!;
      const section = registry.sections.get(f.section)!;
      const trace: TraceNode[] = [{ ...evaluate(section.applicability, null), op: `section ${section.id}` }];
      for (let r = a.recordId === null ? undefined : state.records[a.recordId]; r; r = r.parentId === null ? undefined : state.records[r.parentId]) {
        const g = registry.group(r.groupId)!;
        trace.push({ ...evaluate(g.applicability, null), op: `group ${g.id}` });
        if (r.removed) trace.push(leaf(`record ${r.recordId}`, "removed", "false"));
        if (g.recordApplicability) trace.push({ ...evaluate(g.recordApplicability, r.parentId), op: `record ${r.recordId}` });
      }
      trace.push({ ...evaluate(f.applicability, a.recordId), op: `field ${f.id}` });
      return { applicability: self.field(a), trace };
    },
  };
  return self;
}

/** True unless the field is optional, or its "optional when" condition is settled as true. */
export function isRequired(registry: FormRegistry, evaluator: Evaluator, a: FieldAddress): boolean {
  const req = registry.field(a.fieldId)!.requirement;
  if (typeof req === "string") return req === "required";
  return evaluator.rule(req.optionalWhen, a.recordId).result !== "true";
}

import type { Rule } from "./rule-types";
import type { FormDefinition } from "./types";

/** Nodes: "field:<id>", "group:<id>", "section:<id>". An edge A -> B means A's applicability reads B. */
export interface DependencyGraph {
  dependencies: ReadonlyMap<string, readonly string[]>;
  dependents: ReadonlyMap<string, readonly string[]>;
  cycles: string[][];
}

/** Fields and groups a rule reads. */
export function ruleReferences(rule: Rule): { fields: string[]; groups: string[] } {
  const fields = new Set<string>();
  const groups = new Set<string>();
  const walk = (r: Rule) => {
    switch (r.op) {
      case "eq": case "neq": case "contains": case "containsAny": case "exists":
        fields.add(r.field);
        return;
      case "and": case "or":
        r.rules.forEach(walk);
        return;
      case "not":
        walk(r.rule);
        return;
      case "anyRecord": case "allRecords":
        groups.add(r.group);
        walk(r.where);
        return;
      case "countAtLeast":
        groups.add(r.group);
        return;
      case "always": case "recordTag":
        return;
    }
  };
  walk(rule);
  return { fields: [...fields], groups: [...groups] };
}

export function buildDependencyGraph(form: FormDefinition): DependencyGraph {
  const deps = new Map<string, string[]>();
  const refs = (rule: Rule) => {
    const r = ruleReferences(rule);
    return [...r.fields.map((f) => `field:${f}`), ...r.groups.map((g) => `group:${g}`)];
  };
  for (const s of form.sections) deps.set(`section:${s.id}`, refs(s.applicability));
  for (const g of form.groups) {
    deps.set(`group:${g.id}`, [
      `section:${g.section}`,
      ...(g.parent ? [`group:${g.parent}`] : []),
      ...refs(g.applicability),
      ...(g.recordApplicability ? refs(g.recordApplicability) : []),
      // Completeness of the list depends on the options chosen here.
      ...(g.coversSelection ? [`field:${g.coversSelection.field}`] : []),
    ]);
  }
  for (const f of form.fields) {
    deps.set(`field:${f.id}`, [`section:${f.section}`, ...(f.scope.kind === "group" ? [`group:${f.scope.groupId}`] : []), ...refs(f.applicability), ...(f.validation.refWhere ? refs(f.validation.refWhere) : [])]);
  }
  for (const [k, v] of deps) deps.set(k, [...new Set(v)]);

  const dependents = new Map<string, string[]>();
  for (const [from, tos] of deps) for (const to of tos) dependents.set(to, [...(dependents.get(to) ?? []), from]);
  return { dependencies: deps, dependents, cycles: findCycles(deps) };
}

function findCycles(deps: ReadonlyMap<string, readonly string[]>): string[][] {
  const done = new Set<string>();
  const path: string[] = [];
  const cycles: string[][] = [];
  const visit = (node: string) => {
    const at = path.indexOf(node);
    if (at >= 0) {
      cycles.push([...path.slice(at), node]);
      return;
    }
    if (done.has(node)) return;
    path.push(node);
    for (const next of deps.get(node) ?? []) visit(next);
    path.pop();
    done.add(node);
  };
  for (const node of deps.keys()) visit(node);
  return cycles;
}

/** Everything whose applicability can change when this field changes (transitive). */
export function affectedBy(graph: DependencyGraph, fieldId: string): string[] {
  const seen = new Set<string>();
  const queue = [`field:${fieldId}`];
  while (queue.length) {
    for (const d of graph.dependents.get(queue.shift()!) ?? []) {
      if (!seen.has(d)) {
        seen.add(d);
        queue.push(d);
      }
    }
  }
  return [...seen].sort();
}

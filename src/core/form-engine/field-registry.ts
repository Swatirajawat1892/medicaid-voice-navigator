import { buildDependencyGraph, type DependencyGraph } from "./dependency-graph";
import type { Rule, RuleScalar } from "./rule-types";
import { FormDefinitionSchema } from "./schema";
import { createSectionRegistry, type SectionRegistry } from "./section-registry";
import { type FieldDef, type FormDefinition, FormDefinitionError, type GroupDef } from "./types";

/** Validated, indexed form definition. The only way engine modules see a form. */
export interface FormRegistry {
  form: FormDefinition;
  sections: SectionRegistry;
  graph: DependencyGraph;
  field(id: string): FieldDef | undefined;
  group(id: string): GroupDef | undefined;
  /** Fields of a group, or application fields of a section, in form order. */
  groupFields(groupId: string): readonly FieldDef[];
  /** A group and its ancestors, nearest first. */
  lineage(groupId: string): string[];
}

/**
 * Validates and indexes a form. Throws FormDefinitionError listing every
 * problem: schema violations, duplicate IDs, unknown references, references
 * that cannot be resolved from a field's scope, impossible comparisons and
 * dependency cycles.
 */
export function createFormRegistry(input: unknown): FormRegistry {
  const parsed = FormDefinitionSchema.safeParse(input);
  if (!parsed.success) throw new FormDefinitionError(parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`));
  const form = parsed.data;

  const fields = new Map(form.fields.map((f) => [f.id, f]));
  const groups = new Map(form.groups.map((g) => [g.id, g]));
  const sections = createSectionRegistry(form.sections);
  const lineage = (groupId: string): string[] => {
    const out: string[] = [];
    for (let g = groups.get(groupId); g && !out.includes(g.id); g = g.parent ? groups.get(g.parent) : undefined) out.push(g.id);
    return out;
  };

  const issues = validateReferences(form, fields, groups, sections, lineage);
  if (issues.length) throw new FormDefinitionError(issues);
  const graph = buildDependencyGraph(form);
  if (graph.cycles.length) throw new FormDefinitionError(graph.cycles.map((c) => `dependency cycle: ${c.join(" -> ")}`));

  const byGroup = new Map<string, FieldDef[]>();
  for (const f of form.fields) if (f.scope.kind === "group") byGroup.set(f.scope.groupId, [...(byGroup.get(f.scope.groupId) ?? []), f]);

  return {
    form,
    sections,
    graph,
    field: (id) => fields.get(id),
    group: (id) => groups.get(id),
    groupFields: (id) => byGroup.get(id) ?? [],
    lineage,
  };
}

function validateReferences(
  form: FormDefinition,
  fields: Map<string, FieldDef>,
  groups: Map<string, GroupDef>,
  sections: SectionRegistry,
  lineage: (id: string) => string[],
): string[] {
  const issues: string[] = [];
  const duplicates = (kind: string, ids: string[]) => {
    for (const id of new Set(ids.filter((x, i) => ids.indexOf(x) !== i))) issues.push(`duplicate ${kind} ID: ${id}`);
  };
  duplicates("field", form.fields.map((f) => f.id));
  duplicates("group", form.groups.map((g) => g.id));
  duplicates("section", form.sections.map((s) => s.id));
  duplicates("group idPrefix", form.groups.map((g) => g.idPrefix));

  const checkValue = (where: string, f: FieldDef, value: RuleScalar) => {
    if (f.options) {
      if (!f.options.some((o) => o.value === value)) issues.push(`${where}: ${f.id} has no option "${String(value)}"`);
    } else if (f.dataType === "boolean" ? typeof value !== "boolean" : f.dataType === "integer" || f.dataType === "decimal" ? typeof value !== "number" : typeof value !== "string") {
      issues.push(`${where}: ${f.id} (${f.dataType}) cannot equal ${JSON.stringify(value)}`);
    }
  };
  /** `visible`: groups whose records can be read from here. */
  const checkRule = (where: string, rule: Rule, visible: string[]) => {
    switch (rule.op) {
      case "always":
        return;
      case "and": case "or":
        rule.rules.forEach((r) => checkRule(where, r, visible));
        return;
      case "not":
        checkRule(where, rule.rule, visible);
        return;
      case "recordTag":
        if (!groups.get(rule.group)?.tags?.includes(rule.tag)) issues.push(`${where}: unknown tag ${rule.group}:${rule.tag}`);
        if (!visible.includes(rule.group)) issues.push(`${where}: group ${rule.group} is not reachable from this scope`);
        return;
      case "anyRecord": case "allRecords":
        if (!groups.has(rule.group)) issues.push(`${where}: unknown group ${rule.group}`);
        else checkRule(where, rule.where, lineage(rule.group));
        return;
      case "countAtLeast":
        if (!groups.has(rule.group)) issues.push(`${where}: unknown group ${rule.group}`);
        return;
      default: {
        const f = fields.get(rule.field);
        if (!f) {
          issues.push(`${where}: unknown field ${rule.field}`);
          return;
        }
        if (f.scope.kind === "group" && !visible.includes(f.scope.groupId)) issues.push(`${where}: field ${rule.field} is not reachable from this scope; use a collection predicate`);
        if (rule.op === "contains" || rule.op === "containsAny") {
          if (f.dataType !== "multi_select") issues.push(`${where}: ${rule.op} needs a multi_select, ${f.id} is ${f.dataType}`);
          else for (const v of rule.op === "contains" ? [rule.value] : rule.values) checkValue(where, f, v);
        } else if (rule.op !== "exists") {
          if (!["boolean", "enum", "integer", "decimal", "text"].includes(f.dataType)) issues.push(`${where}: ${rule.op} cannot compare ${f.id} (${f.dataType})`);
          else checkValue(where, f, rule.value);
        }
      }
    }
  };

  if (form.parties) {
    const { people, contact } = form.parties;
    const g = groups.get(people.group);
    if (!g || g.parent || !g.uniqueTags?.includes(people.primaryTag)) issues.push("parties: people.group must be a top-level group with primaryTag as a unique tag");
    if (people.relationshipField && !(fields.get(people.relationshipField)?.scope.kind === "group")) issues.push(`parties: unknown relationship field ${people.relationshipField}`);
    if (fields.get(contact.nameField)?.scope.kind !== "application") issues.push(`parties: ${contact.nameField} must be an application field`);
    checkRule("parties people.selfWhen", people.selfWhen, []);
    checkRule("parties contact.selfWhen", contact.selfWhen, []);
  }
  for (const s of form.sections) {
    checkRule(`section ${s.id}`, s.applicability, []);
    for (const p of s.pages) if (p > form.pageCount) issues.push(`section ${s.id}: page ${p} does not exist`);
  }
  for (const g of form.groups) {
    const where = `group ${g.id}`;
    if (!sections.get(g.section)) issues.push(`${where}: unknown section ${g.section}`);
    if (g.parent && !groups.has(g.parent)) issues.push(`${where}: unknown parent ${g.parent}`);
    if (g.parent && lineage(g.parent).includes(g.id)) issues.push(`${where}: parent cycle`);
    checkRule(where, g.applicability, []);
    if (g.recordApplicability) checkRule(where, g.recordApplicability, g.parent ? lineage(g.parent) : []);
    for (const t of g.requiredTags ?? []) if (!g.tags?.includes(t)) issues.push(`${where}: required tag ${t} is not declared`);
    for (const t of g.uniqueTags ?? []) if (!g.tags?.includes(t)) issues.push(`${where}: unique tag ${t} is not declared`);
    if (g.coversSelection) {
      const sel = fields.get(g.coversSelection.field);
      const rec = fields.get(g.coversSelection.recordField);
      if (sel?.dataType !== "multi_select" || sel.scope.kind !== "application") issues.push(`${where}: coversSelection.field must be an application multi_select`);
      if (rec?.scope.kind !== "group" || rec.scope.groupId !== g.id || rec.dataType !== "enum") issues.push(`${where}: coversSelection.recordField must be an enum of this group`);
    }
  }
  for (const f of form.fields) {
    const where = `field ${f.id}`;
    if (f.formId !== form.formId || f.schemaVersion !== form.schemaVersion) issues.push(`${where}: form or schema version mismatch`);
    if (!sections.get(f.section)) issues.push(`${where}: unknown section ${f.section}`);
    if (f.scope.kind === "group" && !groups.has(f.scope.groupId)) issues.push(`${where}: unknown group ${f.scope.groupId}`);
    const visible = f.scope.kind === "group" ? lineage(f.scope.groupId) : [];
    checkRule(where, f.applicability, visible);
    if (typeof f.requirement === "object") checkRule(where, f.requirement.optionalWhen, visible);
    if ((f.dataType === "enum" || f.dataType === "multi_select") !== Boolean(f.options)) issues.push(`${where}: options are required for, and only for, enum and multi_select`);
    if (f.options && new Set(f.options.map((o) => o.value)).size !== f.options.length) issues.push(`${where}: duplicate option`);
    if (f.dataType === "record_refs" && !groups.has(f.validation.refGroup ?? "")) issues.push(`${where}: record_refs needs a valid refGroup`);
    if (f.validation.refWhere) {
      if (f.dataType !== "record_refs") issues.push(`${where}: refWhere is only for record_refs`);
      else checkRule(`${where} refWhere`, f.validation.refWhere, lineage(f.validation.refGroup ?? ""));
    }
    if (f.relativeToPrimary && !form.parties) issues.push(`${where}: relativeToPrimary needs parties`);
    for (const i of f.openIssues ?? []) if (i.variant && !f.sources.some((s) => s.variant === i.variant)) issues.push(`${where}: open issue ${i.id} names an unknown variant`);
    if (f.origin === "official" && f.sources.length === 0) issues.push(`${where}: official field without a source reference`);
    for (const s of f.sources) if (s.page > form.pageCount) issues.push(`${where}: page ${s.page} does not exist`);
    // Safety: sensitive identifiers and signatures can never be conversational.
    if (f.dataType === "sensitive_id" && f.collectionMode !== "manual_only" && f.collectionMode !== "external_party") issues.push(`${where}: sensitive_id must be manual_only or external_party`);
    if (f.dataType === "signature" && f.collectionMode !== "human_signature") issues.push(`${where}: signature must be human_signature`);
    if (f.implementation === "implemented" && f.collectionMode !== "conversational") issues.push(`${where}: only conversational fields can be implemented`);
  }
  return issues;
}

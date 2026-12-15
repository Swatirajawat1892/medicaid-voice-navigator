import { z } from "zod";
import type { FormRegistry } from "./field-registry";
import { ANSWER_STATUSES, type FieldDef, type FieldValue, type FormState, parseAnswerKey } from "./types";

/**
 * Checks a stored FormState before it is used again. Storage is not trusted to
 * be well formed, and a state written for another form or schema version is
 * refused: guessing how old answers map to new questions could change their
 * meaning.
 */
export type RestoreResult =
  | { ok: true; state: FormState }
  /** `issues` name places, never values. */
  | { ok: false; code: "UNSUPPORTED_SCHEMA_VERSION" | "INVALID_STATE"; issues: string[] };

const Count = z.number().int().min(0);
const Value = z.union([
  z.string(), z.number(), z.boolean(), z.array(z.string()),
  z.object({ currency: z.literal("USD"), cents: z.number().int(), basis: z.literal("gross").optional() }).strict(),
  z.object({ line1: z.string(), unit: z.string().nullable(), city: z.string(), state: z.string(), zip: z.string(), county: z.string().nullable() }).strict(),
]);
const ProvenanceSchema = z.object({ source: z.enum(["user_statement", "typed", "prefill", "external_party", "developer_test"]), evidenceRef: z.string().optional() }).strict();
const ConfirmedSchema = z.object({ value: Value, provenance: ProvenanceSchema, revision: Count }).strict();
const AnswerSchema = z
  .object({
    status: z.enum(ANSWER_STATUSES),
    candidate: z.object({ candidateId: z.string().min(1), value: Value, kind: z.enum(["proposed", "prefilled"]), provenance: ProvenanceSchema, revision: Count }).strict().nullable(),
    confirmed: ConfirmedSchema.nullable(),
    history: z.array(ConfirmedSchema),
    reason: z.string().nullable(),
    recheck: z.enum(["BRANCH_REACTIVATED", "PRIMARY_PERSON_CHANGED"]).optional(),
  })
  .strict();
const StateSchema = z
  .object({
    formId: z.string(), schemaVersion: z.string(), revision: Count, nextSeq: Count.min(1),
    records: z.record(z.string(), z.object({ recordId: z.string(), groupId: z.string(), parentId: z.string().nullable(), tag: z.string().nullable(), seq: Count.min(1), removed: z.boolean() }).strict()),
    answers: z.record(z.string(), AnswerSchema),
    collections: z.record(z.string(), z.enum(["open", "complete", "deferred"])),
  })
  .strict();

const isMoney = (v: FieldValue) => typeof v === "object" && !Array.isArray(v) && "cents" in v;
const isAddress = (v: FieldValue) => typeof v === "object" && !Array.isArray(v) && "line1" in v;

/** Right kind of value for the question. Whether it is still acceptable is decided when it is confirmed. */
function fits(f: FieldDef, v: FieldValue): boolean {
  switch (f.dataType) {
    case "boolean": return typeof v === "boolean";
    case "integer": case "decimal": return typeof v === "number";
    case "money": return isMoney(v);
    case "address": return isAddress(v);
    case "multi_select": case "record_refs": return Array.isArray(v);
    case "informational": case "sensitive_id": case "signature": return false; // Never stored.
    default: return typeof v === "string";
  }
}

export function restoreFormState(registry: FormRegistry, stored: unknown): RestoreResult {
  const head = z.object({ formId: z.string(), schemaVersion: z.string() }).safeParse(stored);
  if (head.success && (head.data.formId !== registry.form.formId || head.data.schemaVersion !== registry.form.schemaVersion)) return { ok: false, code: "UNSUPPORTED_SCHEMA_VERSION", issues: [] };
  const parsed = StateSchema.safeParse(stored);
  if (!parsed.success) return { ok: false, code: "INVALID_STATE", issues: parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.code}`) };
  // exactOptionalPropertyTypes aside, the schema mirrors FormState.
  const state = parsed.data as FormState;

  const issues: string[] = [];
  for (const [id, r] of Object.entries(state.records)) {
    const g = registry.group(r.groupId);
    if (r.recordId !== id || !g || !id.startsWith(`${g.idPrefix}_`)) issues.push(`record ${id}: unknown group or ID`);
    else if (g.parent ? r.parentId === null || !Object.hasOwn(state.records, r.parentId) || state.records[r.parentId]!.groupId !== g.parent : r.parentId !== null) issues.push(`record ${id}: wrong parent`);
    else if (g.tags ? r.tag === null || !g.tags.includes(r.tag) : r.tag !== null) issues.push(`record ${id}: wrong tag`);
    // A reused number would give a new record an existing ID.
    if (r.seq >= state.nextSeq) issues.push(`record ${id}: number not below nextSeq`);
  }
  for (const [key, a] of Object.entries(state.answers)) {
    const at = parseAnswerKey(key);
    const f = registry.field(at.fieldId);
    const group = at.recordId === null ? null : Object.hasOwn(state.records, at.recordId) ? state.records[at.recordId]!.groupId : undefined;
    if (!f || (f.scope.kind === "group" ? group !== f.scope.groupId : group !== null)) {
      issues.push(`answer ${key}: unknown question or record`);
      continue;
    }
    if ([a.candidate, a.confirmed, ...a.history].some((v) => v && !fits(f, v.value))) issues.push(`answer ${key}: wrong kind of value`);
    if ((a.status === "proposed" || a.status === "prefilled") !== (a.candidate !== null)) issues.push(`answer ${key}: status and pending value disagree`);
    if (a.status === "confirmed" && !a.confirmed) issues.push(`answer ${key}: confirmed without a value`);
  }
  for (const g of Object.keys(state.collections)) if (!registry.group(g)) issues.push(`list ${g}: unknown group`);
  return issues.length ? { ok: false, code: "INVALID_STATE", issues } : { ok: true, state };
}

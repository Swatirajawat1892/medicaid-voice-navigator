import { allAddresses } from "./answer-lifecycle";
import type { FormRegistry } from "./field-registry";
import { recordLabel } from "./question-planner";
import { activeRecords, createEvaluator } from "./rule-evaluator";
import {
  type AddressValue, type AnswerStatus, type Applicability, type ConfirmedValue, type FieldAddress, type FieldDef, type FieldValue, type FormState,
  getAnswer, type ImplementationStatus, type MoneyValue, parseAnswerKey, type Provenance, type SourceRef,
} from "./types";

export interface ReviewEntry {
  address: FieldAddress;
  label: string;
  recordLabel: string | null;
  /** Confirmed value only. Pending values are shown separately. */
  confirmed: string | null;
  pending: string | null;
  status: AnswerStatus;
  applicability: Applicability;
  provenance: Provenance | null;
  implementation: ImplementationStatus;
  source: SourceRef | null;
}

export interface ReviewProjection {
  sections: { sectionId: string; title: string; applicability: Applicability; entries: ReviewEntry[] }[];
  /** Confirmed answers that no longer apply, and replaced values. Kept for audit, never shown as current. */
  inactive: { address: FieldAddress; value: string; reason: "not_applicable" | "record_removed" | "replaced" }[];
}

const dollars = (m: MoneyValue) => `$${(m.cents / 100).toFixed(2)}${m.basis === "gross" ? " gross" : ""}`;

export function displayValue(registry: FormRegistry, state: FormState, field: FieldDef, value: FieldValue): string {
  const label = (v: string) => field.options?.find((o) => o.value === v)?.label ?? v;
  switch (field.dataType) {
    case "boolean": return value ? "Yes" : "No";
    case "money": return dollars(value as MoneyValue);
    case "enum": return label(value as string);
    case "multi_select": return (value as string[]).map(label).join("; ");
    case "record_refs": return (value as string[]).map((id) => recordLabel(registry, state, id)).join("; ");
    case "address": {
      const a = value as AddressValue;
      return [a.line1, a.unit, a.city, `${a.state} ${a.zip}`, a.county && `${a.county} County`].filter(Boolean).join(", ");
    }
    default: return String(value);
  }
}

/**
 * Which printed variant of the question a record's answer belongs to. Uses the
 * record's current place among active records, so it is for display and later
 * PDF output only; it is never stored and never identifies a record.
 */
export function sourceFor(registry: FormRegistry, state: FormState, at: FieldAddress): SourceRef | null {
  const sources = registry.field(at.fieldId)!.sources;
  const variants = sources.some((s) => s.variant);
  if (!variants || at.recordId === null) return sources[0] ?? null;
  const r = state.records[at.recordId]!;
  const place = activeRecords(state, r.groupId).filter((x) => x.tag === r.tag).findIndex((x) => x.recordId === r.recordId);
  const tagged = sources.filter((s) => s.variant === r.tag);
  if (tagged.length) return tagged[0]!;
  // Additional records use the remaining variants in printed order; the last one repeats.
  const tags = registry.group(r.groupId)?.tags ?? [];
  const rest = sources.filter((s) => !tags.includes(s.variant ?? ""));
  return rest[Math.min(Math.max(place, 0), rest.length - 1)] ?? null;
}

export function projectReview(registry: FormRegistry, state: FormState): ReviewProjection {
  const evaluator = createEvaluator(registry, state);
  const inactive: ReviewProjection["inactive"] = [];
  const show = (f: FieldDef, v: ConfirmedValue) => displayValue(registry, state, f, v.value);
  const live = new Map(allAddresses(registry, state).map((a) => [`${a.recordId ?? ""}/${a.fieldId}`, a]));

  for (const key of Object.keys(state.answers).sort()) {
    const address = parseAnswerKey(key);
    const f = registry.field(address.fieldId);
    if (!f) continue;
    const a = getAnswer(state, address);
    for (const h of a.history) inactive.push({ address, value: show(f, h), reason: "replaced" });
    if (!a.confirmed) continue;
    if (!live.has(`${address.recordId ?? ""}/${address.fieldId}`)) inactive.push({ address, value: show(f, a.confirmed), reason: "record_removed" });
    else if (evaluator.field(address) === "not_applicable") inactive.push({ address, value: show(f, a.confirmed), reason: "not_applicable" });
  }

  const sections = registry.sections.all.map((s) => ({
    sectionId: s.id,
    title: s.title,
    applicability: evaluator.section(s.id),
    entries: [...live.values()]
      .filter((at) => registry.field(at.fieldId)!.section === s.id)
      .map((address): ReviewEntry => {
        const f = registry.field(address.fieldId)!;
        const a = getAnswer(state, address);
        const applicability = evaluator.field(address);
        const current = applicability !== "not_applicable";
        const source = sourceFor(registry, state, address);
        return {
          address,
          label: source?.label ?? f.question.default,
          recordLabel: address.recordId === null ? null : recordLabel(registry, state, address.recordId),
          confirmed: current && a.confirmed ? show(f, a.confirmed) : null,
          pending: current && a.candidate ? displayValue(registry, state, f, a.candidate.value) : null,
          status: current ? a.status : "not_applicable",
          applicability,
          provenance: current ? (a.confirmed?.provenance ?? a.candidate?.provenance ?? null) : null,
          implementation: f.implementation,
          source,
        };
      }),
  }));
  return { sections, inactive };
}

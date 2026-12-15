import type { FormRegistry } from "./field-registry";
import { activeRecords } from "./rule-evaluator";
import type { FieldAddress, FormState, SourceRef } from "./types";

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

export interface OpenIssue {
  id: string;
  address: FieldAddress;
  text: string;
}

/** Unresolved questions about the official form that affect this answer. */
export function openIssuesFor(registry: FormRegistry, state: FormState, at: FieldAddress): OpenIssue[] {
  const variant = sourceFor(registry, state, at)?.variant;
  return (registry.field(at.fieldId)!.openIssues ?? []).filter((i) => !i.variant || i.variant === variant).map(({ id, text }) => ({ id, address: at, text }));
}

import { activeRecords } from "./rule-evaluator";
import type { FieldDef, FieldValue, FormState, MoneyValue } from "./types";

export type ValidationCode = "TOO_LONG" | "OUT_OF_RANGE" | "DATE_IN_FUTURE" | "DATE_IN_PAST" | "AS_OF_REQUIRED" | "EXCLUSIVE_OPTION" | "UNKNOWN_OPTION" | "UNKNOWN_RECORD" | "REFERENCE_OUT_OF_SCOPE";

/** Compares at the coarser precision, so "2025" is not "before" 2025-06-01. */
const compareDates = (a: string, b: string) => {
  const n = Math.min(a.length, b.length);
  return a.slice(0, n) < b.slice(0, n) ? -1 : a.slice(0, n) > b.slice(0, n) ? 1 : 0;
};

/**
 * Checks a normalized value against the field's rules. `asOf` (YYYY-MM-DD) is
 * supplied by the caller: the engine never reads a clock, so results are
 * reproducible.
 */
export function validateValue(field: FieldDef, value: FieldValue, ctx: { state: FormState; asOf?: string }): ValidationCode | null {
  const v = field.validation;
  if (typeof value === "string" && v.maxLength !== undefined && value.length > v.maxLength) return "TOO_LONG";
  const n = typeof value === "number" ? value : field.dataType === "money" ? (value as MoneyValue).cents / 100 : null;
  if (n !== null && ((v.min !== undefined && n < v.min) || (v.max !== undefined && n > v.max))) return "OUT_OF_RANGE";
  if (field.dataType === "date" && (v.notFuture || v.notPast)) {
    if (!ctx.asOf) return "AS_OF_REQUIRED";
    const c = compareDates(value as string, ctx.asOf);
    if (v.notFuture && c > 0) return "DATE_IN_FUTURE";
    if (v.notPast && c < 0) return "DATE_IN_PAST";
  }
  // A stored value can outlive its option list.
  if (field.options && (Array.isArray(value) ? (value as string[]) : [value]).some((x) => !field.options!.some((o) => o.value === x))) return "UNKNOWN_OPTION";
  if (field.dataType === "multi_select") {
    const picked = value as string[];
    if (picked.length > 1 && field.options!.some((o) => o.exclusive && picked.includes(o.value))) return "EXCLUSIVE_OPTION";
  }
  if (field.dataType === "record_refs") {
    const known = new Set(activeRecords(ctx.state, v.refGroup!).map((r) => r.recordId));
    if ((value as string[]).some((id) => !known.has(id))) return "UNKNOWN_RECORD";
  }
  return null;
}

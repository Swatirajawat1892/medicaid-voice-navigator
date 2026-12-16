/**
 * How a spoken answer is confirmed.
 * - explicit_immediate: read back on its own, before anything else is asked (the default).
 * - explicit_batch: may wait for the other answers of its group and is read back with them.
 * - confirm_on_review: stays a candidate and is read back after the other questions.
 * - manual_only: not asked by voice.
 * No policy confirms anything without the person's own yes.
 */
export type ConfirmationPolicy = "explicit_immediate" | "explicit_batch" | "confirm_on_review" | "manual_only";

export interface BatchItem {
  field: string;
  /** Said in front of the value: "first name", "pay of". */
  label: string;
  /** What people call it when they correct it. */
  words: readonly string[];
}
export interface Batch {
  id: string;
  /** In the order they are asked. Two or three, same person or entry. */
  items: readonly BatchItem[];
}
export interface ConfirmationPlan {
  policies: Readonly<Record<string, ConfirmationPolicy>>;
  batches: readonly Batch[];
}
/** Everything on its own, as before TASK-003D.2. */
export const IMMEDIATE_ONLY: ConfirmationPlan = { policies: {}, batches: [] };

export const MAX_BATCH = 3;
export const batchOf = (plan: ConfirmationPlan, fieldId: string): Batch | null => (plan.policies[fieldId] && plan.policies[fieldId] !== "explicit_batch" ? null : (plan.batches.find((b) => b.items.some((i) => i.field === fieldId)) ?? null));
export const policyOf = (plan: ConfirmationPlan, fieldId: string): ConfirmationPolicy => plan.policies[fieldId] ?? (batchOf(plan, fieldId) ? "explicit_batch" : "explicit_immediate");

import type { EvaluationMode, TraceNode } from "./rule-evaluator";
import type { FieldAddress } from "./types";

/**
 * Metadata-only view of a rule trace, for logs and support tools outside
 * synthetic development.
 *
 * It leaves out everything that states or implies an answer: values, the value
 * a rule compares with, true/false results, record counts and record IDs. A
 * rule such as "pregnant = yes" with the result "true" would disclose the
 * answer even without printing it. Combined rules carry no status either: an
 * "all of" that is decided while one part is open must be false. What remains
 * says which questions were consulted and which of them are still open, enough
 * to find out why a question is waiting.
 */
export interface TraceMetadata {
  op: string;
  fieldId?: string;
  groupId?: string;
  /** Only for a rule that reads one question: whether that question is still open. */
  open?: boolean;
  children: TraceMetadata[];
}

export function projectTrace(node: TraceNode): TraceMetadata {
  const r = node.reads;
  const perRecord = node.op === "anyRecord" || node.op === "allRecords";
  return {
    // Top-level nodes are labelled "section x", "group x", "field x" or "record <id>"; the record ID is dropped.
    op: node.op.startsWith("record ") ? "record" : node.op,
    ...(r && "fieldId" in r ? { fieldId: r.fieldId, open: r.state === "unknown" } : r ? { groupId: r.groupId } : {}),
    // One child per record would reveal how many people are listed.
    children: perRecord ? [] : node.children.map(projectTrace),
  };
}

/** No applicability result: knowing that a follow-up question applies can itself reveal an answer. */
export function projectExplanation(address: FieldAddress, mode: EvaluationMode, trace: TraceNode[]): { fieldId: string; mode: EvaluationMode; trace: TraceMetadata[] } {
  return { fieldId: address.fieldId, mode, trace: trace.map(projectTrace) };
}

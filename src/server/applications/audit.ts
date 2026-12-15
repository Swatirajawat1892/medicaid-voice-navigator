import { createHash } from "node:crypto";
import type { ApplicationCommand } from "../../core/application/commands";
import type { ExecutionContext } from "../../core/application/execution-context";

/** Stable JSON: the same command always gives the same text, whatever the key order. */
const canonical = (v: unknown): string =>
  Array.isArray(v) ? `[${v.map(canonical).join(",")}]` : v !== null && typeof v === "object" ? `{${Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => `${JSON.stringify(k)}:${canonical(x)}`).join(",")}}` : JSON.stringify(v);

/**
 * Recognizes a repeated command without storing it. The random command ID is
 * included so equal answers do not give equal digests. The origin is included
 * so that a command cannot be repeated as if it came from another channel.
 */
export function fingerprint(commandId: string, expectedRevision: number, command: ApplicationCommand, context: ExecutionContext): Buffer {
  const origin = context.channel === "typed" ? undefined : { channel: context.channel, reference: context.reference };
  return createHash("sha256").update(canonical({ commandId, expectedRevision, command, origin })).digest();
}

export interface AuditEntry {
  eventType: string;
  fieldId: string | null;
  recordId: string | null;
  metadata: Record<string, string>;
}

/** What may be written to the audit trail. Built from named properties only, so a value can never slip in. */
export function auditEntry(c: ApplicationCommand, result: { recordId?: string }): AuditEntry {
  const answer = (eventType: string, metadata: Record<string, string> = {}): AuditEntry => ({ eventType, fieldId: "address" in c ? c.address.fieldId : null, recordId: "address" in c ? c.address.recordId : null, metadata });
  switch (c.type) {
    case "propose": return answer("answer.proposed");
    case "confirm": return answer("answer.confirmed");
    case "reject": return answer("answer.rejected");
    case "reaffirm": return answer("answer.reaffirmed");
    case "set_aside": return answer(`answer.${c.as}`);
    case "mark_not_applicable": return answer("answer.marked_not_applicable");
    case "clarify": return answer("answer.clarification_needed", { reason: c.reason });
    case "add_record": return { eventType: "record.added", fieldId: null, recordId: result.recordId ?? null, metadata: { groupId: c.groupId } };
    case "remove_record": return { eventType: "record.removed", fieldId: null, recordId: c.recordId, metadata: {} };
    case "set_collection": return { eventType: `list.${c.status}`, fieldId: null, recordId: null, metadata: { groupId: c.groupId } };
  }
}

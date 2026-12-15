import {
  addRecord, confirmAnswer, type FieldAddress, type FormRegistry, type FormState, getAnswer, markNotApplicable, type Provenance, proposeAnswer, reaffirmAnswer, rejectCandidate, removeRecord, requestClarification,
  setAside, setCollection, type AnswerCode, type RecordCode,
} from "@/core/form-engine";
import type { ClarificationReason } from "./clarification";

/**
 * Everything a client may ask for. Commands are plain data, so they can be
 * sent to a server unchanged (TASK-003C). Each one goes through the form
 * engine; there is no other way to change an application.
 */
export type ApplicationCommand =
  | { type: "propose"; address: FieldAddress; raw: unknown }
  | { type: "confirm"; address: FieldAddress; candidateId: string }
  | { type: "reject"; address: FieldAddress }
  | { type: "reaffirm"; address: FieldAddress }
  | { type: "set_aside"; address: FieldAddress; as: "deferred" | "declined" }
  | { type: "mark_not_applicable"; address: FieldAddress }
  /** The last input could not be used without another question. */
  | { type: "clarify"; address: FieldAddress; reason: ClarificationReason }
  | { type: "add_record"; groupId: string; parentId?: string; tag?: string }
  | { type: "remove_record"; recordId: string }
  | { type: "set_collection"; groupId: string; status: "complete" | "deferred" | "open" };

export type CommandCode = AnswerCode | RecordCode;

export type CommandResult =
  | { ok: true; state: FormState; /** The candidate that was created. */ candidateId?: string; /** The record that was created. */ recordId?: string }
  | { ok: false; code: CommandCode; needsClarification: boolean };

/**
 * Pure: state in, state out. `asOf` and the provenance of proposed values are
 * supplied by whoever owns the state, never by the command.
 */
export function applyCommand(registry: FormRegistry, state: FormState, c: ApplicationCommand, ctx: { asOf: string; provenance: Provenance }): CommandResult {
  const record = (r: ReturnType<typeof addRecord>): CommandResult => (r.ok ? { ok: true, state: r.state, recordId: r.recordId } : { ok: false, code: r.code, needsClarification: false });
  switch (c.type) {
    case "propose": {
      const r = proposeAnswer(registry, state, c.address, c.raw, ctx);
      return r.ok ? { ok: true, state: r.state, candidateId: getAnswer(r.state, c.address).candidate!.candidateId } : r;
    }
    case "confirm":
      return confirmAnswer(registry, state, c.address, c.candidateId, ctx);
    case "reject":
      return rejectCandidate(registry, state, c.address);
    case "reaffirm":
      return reaffirmAnswer(registry, state, c.address, ctx);
    case "set_aside":
      return setAside(registry, state, c.address, c.as);
    case "mark_not_applicable":
      return markNotApplicable(registry, state, c.address);
    case "clarify":
      return requestClarification(registry, state, c.address, c.reason);
    case "add_record":
      return record(addRecord(registry, state, { groupId: c.groupId, ...(c.parentId ? { parentId: c.parentId } : {}), ...(c.tag ? { tag: c.tag } : {}) }));
    case "remove_record":
      return record(removeRecord(registry, state, c.recordId));
    case "set_collection": {
      const r = setCollection(registry, state, c.groupId, c.status);
      return r.ok ? r : { ...r, needsClarification: false };
    }
  }
}

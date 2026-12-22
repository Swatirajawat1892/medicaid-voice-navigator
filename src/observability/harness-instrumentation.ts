import { currentScope, type Data, type Level, quietly, type Scope } from "./tracing";
import type { DiagnosticEvent } from "./types";
import { sectionOf } from "./vocabulary";

/** Writes a log entry unless the same one was written very often in the last minute. */
export function log(s: Scope, level: Level, event: string, data: Data): void {
  const { ok, suppressed } = s.limiter.allow(`${event}:${data.reason ?? data.code ?? ""}`);
  if (suppressed) s.signals.log("info", "telemetry.suppressed", { count: suppressed, repeatedEvent: event }, s.at);
  if (ok) s.signals.log(level, event, { channel: s.channel, ...data }, s.at);
}

const stats = (status: unknown) => {
  const n = (k: string) => { const m = new RegExp(`\\b${k}:(\\d+)`).exec(String(status ?? "")); return m ? Number(m[1]) : undefined; };
  return { toolsOffered: n("tools"), confirmedFacts: n("facts"), contextCharacters: n("chars") };
};

export const HARNESS_EVENTS: ReadonlySet<string> = new Set([
  "context_built", "grounding", "command", "confirmation", "read_back", "application_changed", "applicability_changed", "focus", "outcome_unclear", "sensitive_number_ignored", "question", "uncertain_speech_ignored", "revision", "structured", "group", "change_request", "tool_arguments",
]);

/**
 * Decisions of the conversation about a saved application. The same for voice
 * and for the Studio text agent. Commands are measured at the repository
 * (database-instrumentation.ts), so the "command" event is not used here.
 */
export function harnessEvent(s: Scope, e: DiagnosticEvent): void {
  const { signals, at } = s;
  const sectionId = sectionOf(e.fieldId);
  const where: Data = { ...(e.fieldId ? { fieldId: e.fieldId } : {}), ...(sectionId ? { sectionId } : {}), ...(e.recordId ? { recordId: e.recordId } : {}), ...(e.version === undefined ? {} : { applicationRevision: e.version }) };
  const code = e.code as string | undefined, reason = e.reason as string | undefined, status = e.status as string | undefined;
  switch (e.kind) {
    case "command":
      return;
    case "context_built": {
      const size = stats(status);
      const ms = typeof e.durationMs === "number" ? e.durationMs : null;
      const data = { step: code, contextReason: s.contextReason, ...size, ...where };
      const step = `${code}/${String(e.recordId ?? "")}/${String(e.fieldId ?? "")}`;
      if (s.memory.planned !== step) {
        s.memory.planned = step;
        at?.moment("harness.event", { event: "question.planned", step: code, ...where });
        signals.metric("form_question", 1, { status: "planned" }, at);
      }
      if (ms === null) at?.moment("context.build", { ...data, durationMeasured: false });
      else {
        // Reported when it was done: it began that much earlier.
        at?.child("context.build", data, { startTime: new Date(Date.now() - ms) }).end();
        signals.metric("context_build_ms", ms, { step: code }, at);
      }
      if (size.contextCharacters !== undefined) signals.metric("context_characters", size.contextCharacters, { step: code }, at);
      if (size.confirmedFacts !== undefined) signals.metric("context_facts", size.confirmedFacts, { step: code }, at);
      if (size.toolsOffered !== undefined) signals.metric("context_tools", size.toolsOffered, { step: code }, at);
      return;
    }
    case "grounding": {
      const ok = code === "GROUNDED";
      at?.moment("harness.grounding", { status: ok ? "accepted" : "rejected", code, dataType: status, ...where });
      signals.metric("grounding", 1, { status: ok ? "accepted" : "rejected", code, dataType: status }, at);
      return log(s, ok ? "info" : "warn", ok ? "grounding.accepted" : "grounding.rejected", { code, dataType: status, ...where });
    }
    case "confirmation": {
      const ok = code === "AFFIRMED";
      const candidates = typeof e.candidates === "string" && e.candidates.startsWith("cand_") ? e.candidates : undefined;
      const grouping = candidates?.includes("+") ? "group" : "single";
      const retry = typeof e.retry === "number" ? e.retry : 0;
      const data = { code, reason, attempt: e.attempt as number, retry, candidates, grouping, userTurns: e.turns as string, readBackState: e.readBack as string, ...where };
      at?.moment("harness.confirmation", { status: ok ? "accepted" : "rejected", ...data });
      signals.metric("confirmation", 1, { code, reason, retries: retry >= 3 ? "3+" : String(retry), grouping }, at);
      return log(s, ok ? "info" : "warn", ok ? "confirmation.accepted" : "confirmation.rejected", data);
    }
    case "group": {
      const data = { status, code, candidates: e.candidates as string, saved: e.saved as number, count: e.count as number, ...where };
      const event = status === "complete" ? "group.confirmed" : status === "partial" ? "group.partial" : "group.refused";
      at?.moment("harness.event", { event, ...data });
      signals.metric("confirmation_group", 1, { status, code }, at);
      return log(s, status === "complete" ? "info" : "warn", event, data);
    }
    case "structured": {
      const retry = typeof e.retry === "number" ? e.retry : 0;
      const data = { status, parts: e.parts as string, asked: e.asked as string, accepted: e.accepted as string, corrected: e.corrected as string, unclear: e.unclear as string, retry, ...where };
      at?.moment("structured.collect", data);
      if (status !== "collecting") signals.metric("structured_answer", 1, { status }, at);
      for (const [key, what] of [["asked", "requested"], ["accepted", "accepted"], ["corrected", "corrected"], ["unclear", "unclear"]] as const) {
        for (const part of typeof e[key] === "string" ? (e[key] as string).split(" ") : []) signals.metric("structured_part", 1, { part, status: what }, at);
      }
      if (retry > 0 && typeof e.asked === "string") signals.metric("structured_retry", 1, { part: e.asked }, at);
      return log(s, e.unclear || status === "left_for_screen" ? "warn" : "info", `structured.${status}`, data);
    }
    case "revision":
      at?.moment("harness.event", { event: "revision.changed", origin: e.origin as string, ...where });
      signals.metric("form_revision", 1, { origin: e.origin as string }, at);
      // A revision made by voice already has its command in the log.
      return e.origin === "voice" ? undefined : log(s, "info", "revision.changed", { origin: e.origin as string, ...where });
    case "read_back":
      if (status === "not_said") {
        at?.moment("audio.readback", { status, ...where });
        signals.metric("readback", 1, { status }, at);
        return log(s, "warn", "readback.omitted", { step: code, ...where });
      }
      // Counted at playback; here it is known which question it was about.
      return log(s, status === "delivered" ? "info" : "warn", status === "delivered" ? "readback.delivered" : "readback.interrupted", where);
    case "question": {
      const data = { step: code, reason, ...(typeof e.retry === "number" ? { retry: e.retry } : {}), ...where };
      at?.moment("harness.event", { event: QUESTION[status ?? ""] ?? "harness.other", status, ...data });
      signals.metric("form_question", 1, { status }, at);
      return log(s, status === "asked_for" || status === "confirmed_on_screen" || status === "reused" ? "info" : "warn", QUESTION[status ?? ""] ?? "harness.other", data);
    }
    case "application_changed":
      at?.moment("harness.event", { event: "application.changed", ...where });
      signals.metric("form_changed_elsewhere", 1, {}, at);
      return log(s, "info", "application.changed", where);
    case "applicability_changed":
      at?.moment("harness.event", { event: "application.branch", sectionId: code, applicability: status });
      return signals.metric("form_branch", 1, { sectionId: code, applicability: status }, at);
    case "outcome_unclear":
      at?.moment("harness.event", { event: status === "unknown" ? "command.outcome_unclear" : "command.reconciled", status, command: code, ...where });
      signals.metric("app_reconciliation", 1, { status }, at);
      return log(s, "error", status === "unknown" ? "command.outcome_unclear" : "command.reconciled", { status, command: code, ...where });
    case "sensitive_number_ignored":
    case "uncertain_speech_ignored":
      at?.moment("harness.event", { event: "input.ignored", reason: e.kind });
      signals.metric("voice_input_ignored", 1, { reason: e.kind }, at);
      return log(s, "warn", "input.ignored", { reason: e.kind });
    case "change_request":
      at?.moment("harness.event", { event: "change.requested", status, ...where });
      signals.metric("change_request", 1, { status }, at);
      return log(s, status === "reopened" ? "info" : "warn", "change.requested", { status, ...where });
    case "tool_arguments":
      at?.moment("harness.event", { event: "tool.arguments", toolName: code, parts: e.parts as string });
      return log(s, "warn", "tool.arguments", { toolName: code, parts: e.parts as string });
    case "focus":
      return at?.moment("harness.event", { event: "question.requested", ...where });
    default:
      // A later version's event: visible, with everything that is on the allowlist.
      return other(s, e, where);
  }
}
const QUESTION: Record<string, string> = { reused: "question.reused", not_said: "question.omitted", undelivered: "question.undelivered", interrupted: "question.interrupted", asked_for: "question.requested", left_for_screen: "question.left_for_screen", confirmed_on_screen: "question.confirmed_on_screen" };

type Mapper = (e: DiagnosticEvent) => { event: string; level?: Level; data?: Data } | null;
const mappers = new Map<string, Mapper>();
/** For events this module does not know yet. The data still passes the allowlist. */
export const registerEvent = (kind: string, map: Mapper) => { mappers.set(kind, map); };
export const isRegisteredEvent = (kind: string) => mappers.has(kind);

function other(s: Scope, e: DiagnosticEvent, where: Data): void {
  const m = mappers.get(e.kind)?.(e);
  if (m === null) return;
  const data = { code: e.code as string, reason: e.reason as string, status: e.status as string, ...where, ...m?.data };
  const given = Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined));
  s.at?.moment("harness.event", { event: m?.event ?? "harness.other", ...given });
  log(s, m?.level ?? "info", m?.event ?? "harness.other", given);
}

/** For a conversation without a voice session: belongs to whatever operation is running. */
export function recordHarnessEvent(e: object & { kind: string }): void {
  const s = currentScope();
  if (s) quietly(s.signals, () => harnessEvent(s, e as DiagnosticEvent));
}

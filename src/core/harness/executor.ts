import { createHash, randomUUID } from "node:crypto";
import type { ConfirmationEvidence, EvidenceDecision } from "./confirmation-evidence";
import { getFieldDefinition, isWritableField } from "../form-engine/field-catalog";
import type { ApplicationStateRepository } from "../state/repository";
import type { ExecutionEvent, ExecutionOutcome, SessionRecord, TrustedScope } from "../state/types";
import { ERROR_MESSAGES, type ErrorCode, ToolRejection } from "./errors";
import { confirmAnswers, proposeAnswers, type TurnContext } from "./operations";
import { isToolName, TOOL_SPECS, type ToolName, type ToolResult } from "./tool-specs";

export interface ExecutionRequest {
  /** Resolved by the server from the authenticated session, never from model output. */
  scope: TrustedScope;
  toolName: string;
  /** Raw arguments as received (object or JSON string). Validated here. */
  rawArguments: unknown;
  /** Provider/agent tool-call ID observed by the server; the idempotency key. */
  toolCallId: string;
  turn: TurnContext;
  /** Server-derived user evidence for confirmations (never from the model). */
  evidence?: ConfirmationEvidence;
}

export interface ExecutorDeps {
  repo: ApplicationStateRepository;
  now?: () => Date;
  clock?: () => number;
  newProposalId?: () => string;
  newEventId?: () => string;
}

export interface ExecutionResult {
  result: ToolResult;
  event: ExecutionEvent;
}

const MAX_TOOL_CALL_ID = 128;

export function createExecutor(deps: ExecutorDeps) {
  const now = deps.now ?? (() => new Date());
  const clock = deps.clock ?? (() => performance.now());
  const newProposalId = deps.newProposalId ?? (() => `prop_${randomUUID().slice(0, 12)}`);
  const newEventId = deps.newEventId ?? (() => `evt_${randomUUID()}`);

  return async function execute(req: ExecutionRequest): Promise<ExecutionResult> {
    const started = clock();
    const toolName = isToolName(req.toolName) ? req.toolName : "unknown";

    let evidenceDecision: EvidenceDecision | null = null;
    const reject = (code: ErrorCode, details: { currentVersion?: number; fields?: string[]; reason?: string } = {}): ToolResult => ({
      ok: false,
      tool: toolName,
      code,
      message: ERROR_MESSAGES[code],
      ...(details.currentVersion !== undefined ? { currentVersion: details.currentVersion } : {}),
      ...(details.fields?.length ? { fields: details.fields.slice(0, 5) } : {}),
      ...(details.reason ? { reason: details.reason } : {}),
    });

    const makeEvent = (
      outcome: ExecutionOutcome,
      result: ToolResult,
      fieldIds: string[],
      versionBefore: number,
      versionAfter: number,
    ): ExecutionEvent => ({
      eventId: newEventId(),
      sessionId: req.scope.sessionId,
      applicationId: req.scope.applicationId,
      channel: req.scope.channel,
      turnId: req.turn.turnId,
      responseId: req.turn.responseId,
      toolCallId: req.toolCallId.slice(0, MAX_TOOL_CALL_ID),
      toolName,
      outcome,
      code: result.ok ? null : result.code,
      fieldIds,
      evidence: evidenceDecision ? `${req.evidence?.kind ?? "none"}:${evidenceDecision.verdict}:${evidenceDecision.reason}` : null,
      versionBefore,
      versionAfter,
      durationMs: Math.round((clock() - started) * 100) / 100,
      at: now().toISOString(),
    });

    // 1. Resolve trusted scope against the stored application.
    const current = await deps.repo.getState(req.scope.sessionId);
    if (
      !current ||
      current.applicationId !== req.scope.applicationId ||
      current.actorId !== req.scope.actorId
    ) {
      const result = reject("SCOPE_DENIED");
      return { result, event: makeEvent("rejected", result, [], -1, -1) };
    }

    const preReject = async (code: ErrorCode, details: { fields?: string[] } = {}, fieldIds: string[] = []) => {
      const result = reject(code, details);
      const event = makeEvent("rejected", result, fieldIds, current.version, current.version);
      await deps.repo.appendEvent(req.scope.sessionId, event);
      return { result, event };
    };

    // 2. Tool allowlist.
    if (!isToolName(req.toolName)) return preReject("UNKNOWN_TOOL");
    if (!req.toolCallId || req.toolCallId.length > MAX_TOOL_CALL_ID) return preReject("TOOL_CALL_ID_REQUIRED");

    // 3. Argument validation. Report invalid paths only, never values.
    let raw = req.rawArguments;
    if (typeof raw === "string") {
      try {
        raw = JSON.parse(raw);
      } catch {
        return preReject("INVALID_ARGUMENTS");
      }
    }
    const parsed = TOOL_SPECS[req.toolName].input.safeParse(raw);
    if (!parsed.success) {
      const fields = [...new Set(parsed.error.issues.map((i) => i.path.join(".") || "(root)"))];
      return preReject("INVALID_ARGUMENTS", { fields });
    }
    const args = parsed.data as { expectedVersion: number } & Record<string, unknown>;
    const fieldIds = collectFieldIds(req.toolName, args);

    // 4. Field applicability.
    if (fieldIds.some((f) => !getFieldDefinition(f))) return preReject("UNKNOWN_FIELD", {}, fieldIds);
    if (fieldIds.some((f) => !isWritableField(f))) return preReject("FIELD_NOT_WRITABLE", {}, fieldIds);

    const argsHash = hashArgs(req.toolName, parsed.data);
    const toolCallId = req.toolCallId;
    const turn = req.turn;

    // 5-9 run atomically against a private draft.
    try {
      return await deps.repo.transact(req.scope.sessionId, (draft: SessionRecord): ExecutionResult => {
        const versionBefore = draft.state.version;
        const finish = (outcome: ExecutionOutcome, result: ToolResult, store: boolean) => {
          if (store) draft.idempotency[toolCallId] = { argsHash, result };
          const event = makeEvent(outcome, result, fieldIds, versionBefore, draft.state.version);
          draft.events.push(event);
          return { result, event };
        };

        // Deduplicate before the version check: a replay of a call that already
        // succeeded must return the original result, not STALE_VERSION.
        const previous = draft.idempotency[toolCallId];
        if (previous) {
          if (previous.argsHash !== argsHash) return finish("rejected", reject("IDEMPOTENCY_CONFLICT"), false);
          const replay = { ...(previous.result as ToolResult) };
          if (replay.ok) replay.replayed = true;
          return finish("replayed", replay, false);
        }

        // Interruption fence: never apply a call from a superseded turn.
        if (turn.stale) return finish("rejected", reject("STALE_TURN"), true);

        if (args.expectedVersion !== draft.state.version) {
          return finish("rejected", reject("STALE_VERSION", { currentVersion: draft.state.version }), true);
        }

        const ctx = {
          toolCallId,
          turn,
          now: now(),
          newProposalId,
          ...(req.evidence ? { evidence: req.evidence } : {}),
          onEvidenceDecision: (d: EvidenceDecision) => (evidenceDecision = d),
        };
        // Operations validate fully before mutating; on rejection we restore the
        // untouched snapshot so no partial change is committed.
        const snapshot = structuredClone(draft.state);
        try {
          const data =
            req.toolName === "propose_answers"
              ? proposeAnswers(draft.state, parsed.data as never, ctx)
              : confirmAnswers(draft.state, parsed.data as never, ctx);
          const ok: ToolResult = { ok: true, tool: toolName, version: draft.state.version, replayed: false, data };
          return finish("executed", ok, true);
        } catch (err) {
          draft.state = snapshot;
          if (err instanceof ToolRejection) {
            return finish("rejected", reject(err.code, { ...err.details, currentVersion: draft.state.version }), true);
          }
          throw err;
        }
      });
    } catch {
      return preReject("INTERNAL_ERROR", {}, fieldIds);
    }
  };
}

export type Executor = ReturnType<typeof createExecutor>;

function collectFieldIds(tool: ToolName, args: Record<string, unknown>): string[] {
  const list = (tool === "propose_answers" ? args.answers : args.confirmations) as { fieldId: string }[];
  return list.map((x) => x.fieldId);
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.keys(value as Record<string, unknown>)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify((value as Record<string, unknown>)[k])}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value);
}

function hashArgs(tool: string, args: unknown): string {
  return createHash("sha256").update(`${tool}\n${stableStringify(args)}`).digest("hex");
}

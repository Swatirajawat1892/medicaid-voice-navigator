import { randomUUID } from "node:crypto";
import type { UtteranceTurn } from "../../core/harness/confirmation-evidence";
import type { Executor } from "../../core/harness/executor";
import { buildAssistantInstructions } from "../../core/harness/instructions";
import { resolveNameEvidence, sameName } from "../../core/harness/name-evidence";
import { applyPresentation } from "../../core/harness/presentation";
import { transcriptMentionsValue } from "../../core/harness/readback";
import type { ApplicationStateRepository } from "../../core/state/repository";
import type { TrustedScope } from "../../core/state/types";
import type { BackendCall, BackendResult, ConversationBackend, ResponseKind, ResponsePlan } from "./conversation-backend";

/** After this many failed name proposals in a row, offer typed input. */
export const NAME_ATTEMPTS_BEFORE_TYPED_OFFER = 2;

/** Appended to the session instructions for gate-initiated responses (no tools). */
export const CLARIFY_NOTE =
  "Input check: the user's last audio was unclear and has been discarded. You did not hear any words from it. Say briefly that you did not catch that and ask the user to repeat it (they can also spell the name, or type it on screen). Do not guess what they said, do not mention any name or value from it, and do not call tools.";
export const RESUME_NOTE =
  "Input check: background noise, not the user, interrupted your last reply, and it has been discarded. Briefly repeat your last question. Do not treat the noise as an answer and do not call tools.";

/**
 * The isolated first-name test (TASK-002 to TASK-002.3): one field, in memory,
 * not connected to any saved application. Moved here unchanged from
 * VoiceSessionController in TASK-003D.
 */
export class FirstNameBackend implements ConversationBackend {
  /** Consecutive propose_answers rejections (evidence or spelling). */
  private nameFailures = 0;

  constructor(private readonly deps: { scope: TrustedScope; repo: ApplicationStateRepository; execute: Executor }) {}

  private state() {
    return this.deps.repo.getState(this.deps.scope.sessionId);
  }

  async version(): Promise<number> {
    return (await this.state())?.version ?? 0;
  }

  planResponse(kind: ResponseKind, turns: UtteranceTurn[]): ResponsePlan | Promise<ResponsePlan> {
    return kind === "greeting" || kind === "continuation" ? { forced: false } : this.plan(kind, turns);
  }
  private async plan(kind: ResponseKind, turns: UtteranceTurn[]): Promise<ResponsePlan> {
    if (kind === "clarify" || kind === "resume") {
      return { forced: false, response: { instructions: `${buildAssistantInstructions("voice", await this.state())}\n\n${kind === "clarify" ? CLARIFY_NOTE : RESUME_NOTE}`, tool_choice: "none" } };
    }
    // The user stated or spelled a name: the response must be the tool call
    // itself, so nothing is spoken before the result (no "I'll record that…").
    if (kind === "turn" && (await this.shouldForcePropose(turns))) return { forced: true, response: { tool_choice: { type: "function", name: "propose_answers" } } };
    return { forced: false };
  }

  /**
   * True when the accepted answer contains an explicit name statement or
   * spelling for the (unconfirmed) first name, and it is not simply repeating
   * the pending proposal (e.g. "Yes, Maria" while confirming).
   */
  private async shouldForcePropose(accepted: UtteranceTurn[]): Promise<boolean> {
    const answer = (await this.state())?.answers["applicant.first_name"];
    if (!answer || answer.status === "confirmed") return false;
    const r = resolveNameEvidence(accepted.filter((t) => t.status === "completed" && t.transcript).map((t) => ({ userTurnSeq: t.userTurnSeq, transcript: t.transcript!, logprobs: t.logprobs ?? null })));
    if (r.status !== "resolved" && r.status !== "ambiguous") return false;
    if (r.statement === "bare") return false;
    if (r.status === "resolved" && answer.proposed && sameName(answer.proposed.value, r.candidate!)) return false;
    return true;
  }

  async readBackIds(_responseId: string, transcript: string): Promise<string[]> {
    return Object.values((await this.state())?.answers ?? {})
      .map((a) => a.proposed)
      .filter((p): p is NonNullable<typeof p> => p !== null && p.status === "pending" && transcriptMentionsValue(transcript, p.value))
      .map((p) => p.proposalId);
  }

  async onPlayback(r: { versionAtStart: number; readBackProposalIds: string[] }, outcome: "delivered" | "interrupted", userTurnSeq: number): Promise<boolean> {
    if (outcome === "delivered" && r.readBackProposalIds.length === 0) return false; // not a read-back
    const affected = await this.deps.repo.transact(this.deps.scope.sessionId, (d) =>
      applyPresentation(d.state, { outcome, versionAtResponseStart: r.versionAtStart, userTurnSeq, ...(outcome === "delivered" ? { onlyProposalIds: r.readBackProposalIds } : {}) }),
    );
    return affected.length > 0;
  }

  async execute(call: BackendCall): Promise<BackendResult> {
    const needsEvidence = call.name === "confirm_answers" || call.name === "propose_answers";
    const { result, event } = await this.deps.execute({
      scope: this.deps.scope, toolName: call.name, rawArguments: call.arguments, toolCallId: call.callId, turn: call.turn,
      ...(needsEvidence ? { evidence: { kind: "utterances" as const, turns: call.turns } } : {}),
    });
    let output: unknown = result;
    if (call.name === "propose_answers") {
      if (result.ok) this.nameFailures = 0;
      else if (result.code.startsWith("PROPOSAL_")) {
        this.nameFailures += 1;
        if (this.nameFailures >= NAME_ATTEMPTS_BEFORE_TYPED_OFFER) {
          output = {
            ...result,
            offerTypedInput: true,
            message: `${result.message} This was attempt ${this.nameFailures}. Do not just ask again: offer to let the user type the name in the box on screen, or spell it slowly.`,
          };
        }
      }
    }
    return {
      output,
      applied: event.code !== "STALE_TURN",
      entry: {
        turnId: event.turnId, toolName: event.toolName, status: event.outcome, ...(event.code ? { code: event.code } : {}), ...(event.evidence ? { reason: event.evidence } : {}),
        durationMs: event.durationMs, version: event.versionAfter,
      },
    };
  }

  async onCancelledCall(call: Omit<BackendCall, "turns">): Promise<void> {
    const version = (await this.state())?.version ?? -1;
    await this.deps.repo.appendEvent(this.deps.scope.sessionId, {
      eventId: `evt_${randomUUID()}`,
      sessionId: this.deps.scope.sessionId,
      applicationId: this.deps.scope.applicationId,
      channel: "voice",
      turnId: call.turn.turnId,
      responseId: call.responseId,
      toolCallId: call.callId.slice(0, 128),
      toolName: call.name === "propose_answers" || call.name === "confirm_answers" ? call.name : "unknown",
      outcome: "rejected",
      code: "RESPONSE_CANCELLED",
      fieldIds: [],
      evidence: null,
      versionBefore: version,
      versionAfter: version,
      durationMs: 0,
      at: new Date().toISOString(),
    });
  }
}

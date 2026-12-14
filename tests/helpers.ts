import type { ConfirmationEvidence } from "@/core/harness/confirmation-evidence";
import { createExecutor, type ExecutionRequest } from "@/core/harness/executor";
import type { TurnContext } from "@/core/harness/operations";
import { applyPresentation, type PresentationOutcome } from "@/core/harness/presentation";
import { InMemoryApplicationStateRepository } from "@/core/state/in-memory-repository";
import type { TrustedScope } from "@/core/state/types";

export const FIRST_NAME = "applicant.first_name";

export async function setup(sessionId = "sess_a") {
  const repo = new InMemoryApplicationStateRepository(() => new Date("2026-12-12T00:00:00Z"));
  let n = 0;
  const execute = createExecutor({ repo, newProposalId: () => `prop_${++n}` });
  const scope: TrustedScope = { sessionId, applicationId: `app_${sessionId}`, actorId: "demo-actor", channel: "voice" };
  await repo.createSession(scope, [FIRST_NAME]);
  let call = 0;
  /**
   * Unless evidence is given: confirm calls get an affirmative user utterance in
   * the calling turn, and propose calls get "My first name is <value>".
   */
  const run = (
    toolName: string,
    rawArguments: unknown,
    turn: Partial<TurnContext> = {},
    toolCallId = `call_${++call}`,
    evidence?: ConfirmationEvidence,
  ) => {
    const fullTurn = { turnId: "turn_1", responseId: "resp_1", userTurnSeq: 1, stale: false, ...turn };
    const req: ExecutionRequest = {
      scope,
      toolName,
      rawArguments,
      toolCallId,
      turn: fullTurn,
      ...(evidence
        ? { evidence }
        : toolName === "confirm_answers"
          ? { evidence: saidYes(fullTurn.userTurnSeq) }
          : toolName === "propose_answers"
            ? { evidence: saidName(fullTurn.userTurnSeq, proposedValue(rawArguments)) }
            : {}),
    };
    return execute(req);
  };
  const present = (outcome: PresentationOutcome, versionAtResponseStart: number, userTurnSeq: number) =>
    repo.transact(sessionId, (d) => applyPresentation(d.state, { outcome, versionAtResponseStart, userTurnSeq }));
  const state = async () => (await repo.getState(sessionId))!;
  return { repo, execute, scope, run, present, state };
}

export const proposeArgs = (expectedVersion: number, value = "Maria") => ({
  expectedVersion,
  answers: [{ fieldId: FIRST_NAME, value }],
});

export const confirmArgs = (expectedVersion: number, proposalId: string) => ({
  expectedVersion,
  confirmations: [{ proposalId, fieldId: FIRST_NAME }],
});

export function proposalIdOf(result: { ok: boolean; data?: unknown }): string {
  const data = result.data as { proposals: { proposalId: string }[] };
  return data.proposals[0]!.proposalId;
}

export const utterance = (userTurnSeq: number, transcript: string | null, status: "completed" | "failed" | "missing" = "completed") => ({
  userTurnSeq,
  status,
  transcript,
  quality: null,
});

export function saidYes(userTurnSeq: number): ConfirmationEvidence {
  return { kind: "utterances", turns: [utterance(userTurnSeq, "Yes, that's correct.")] };
}

export function saidName(userTurnSeq: number, value: string): ConfirmationEvidence {
  return { kind: "utterances", turns: [utterance(userTurnSeq, `My first name is ${value}.`)] };
}

/** First proposed value from raw propose_answers arguments (object or JSON string). */
function proposedValue(raw: unknown): string {
  try {
    const args = (typeof raw === "string" ? JSON.parse(raw) : raw) as { answers?: { value?: unknown }[] };
    const v = args?.answers?.[0]?.value;
    return typeof v === "string" ? v : "";
  } catch {
    return "";
  }
}

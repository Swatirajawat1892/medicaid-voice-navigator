import { normalizeFieldValue } from "../form-engine/field-catalog";
import type { ApplicationState, Proposal } from "../state/types";
import { ToolRejection } from "./errors";
import type { ConfirmAnswersArgs, ProposeAnswersArgs } from "./tool-specs";

/** Server-derived turn facts. Never taken from model arguments. */
export interface TurnContext {
  turnId: string;
  responseId: string | null;
  /** Number of finalized user turns at the time the calling response began. */
  userTurnSeq: number;
  /** True if the user started speaking after the calling response began. */
  stale: boolean;
}

export interface OperationContext {
  toolCallId: string;
  turn: TurnContext;
  now: Date;
  newProposalId: () => string;
}

function assertUniqueFields(fieldIds: string[]) {
  if (new Set(fieldIds).size !== fieldIds.length) throw new ToolRejection("AMBIGUOUS_REQUEST");
}

/** Mutates the draft state. Throws ToolRejection with no partial effects (draft is discarded). */
export function proposeAnswers(state: ApplicationState, args: ProposeAnswersArgs, ctx: OperationContext) {
  assertUniqueFields(args.answers.map((a) => a.fieldId));
  const normalized = args.answers.map((a, i) => {
    const value = normalizeFieldValue(a.fieldId, a.value);
    if (value === null) throw new ToolRejection("INVALID_VALUE", { fields: [`answers.${i}.value`] });
    const answer = state.answers[a.fieldId];
    if (!answer) throw new ToolRejection("UNKNOWN_FIELD");
    if (answer.status === "confirmed") throw new ToolRejection("ALREADY_CONFIRMED", { fields: [`answers.${i}.fieldId`] });
    return { fieldId: a.fieldId, value };
  });

  const newVersion = state.version + 1;
  const created: Proposal[] = normalized.map(({ fieldId, value }) => {
    const answer = state.answers[fieldId]!;
    if (answer.proposed) markHistory(state, answer.proposed.proposalId, "superseded");
    const proposal: Proposal = {
      proposalId: ctx.newProposalId(),
      fieldId,
      value,
      status: "pending",
      createdVersion: newVersion,
      createdByToolCallId: ctx.toolCallId,
      createdInTurnId: ctx.turn.turnId,
      presentation: "not_presented",
      deliveredAtUserTurnSeq: null,
    };
    answer.proposed = proposal;
    answer.status = "proposed";
    state.proposalHistory.push({ ...proposal });
    return proposal;
  });

  state.version = newVersion;
  state.updatedAt = ctx.now.toISOString();
  return {
    proposals: created.map((p) => ({ proposalId: p.proposalId, fieldId: p.fieldId, value: p.value, status: "proposed" })),
    nextStep: "Read the value back to the user and ask them to confirm it explicitly.",
  };
}

/**
 * Confirmation policy (server-enforced, independent of what the model claims):
 * the proposal must be the current pending one, its read-back must have been
 * delivered without interruption, and the call must come from a response to a
 * user turn finalized after that delivery.
 */
export function confirmAnswers(state: ApplicationState, args: ConfirmAnswersArgs, ctx: OperationContext) {
  assertUniqueFields(args.confirmations.map((c) => c.fieldId));
  const targets = args.confirmations.map((c, i) => {
    const answer = state.answers[c.fieldId];
    if (!answer) throw new ToolRejection("UNKNOWN_FIELD");
    const proposal = answer.proposed;
    if (!proposal || proposal.proposalId !== c.proposalId || proposal.status !== "pending") {
      throw new ToolRejection("PROPOSAL_NOT_CURRENT", { fields: [`confirmations.${i}.proposalId`] });
    }
    if (proposal.presentation === "interrupted") throw new ToolRejection("CONFIRMATION_PROMPT_INTERRUPTED");
    if (proposal.presentation === "not_presented" || proposal.deliveredAtUserTurnSeq === null) {
      throw new ToolRejection("CONFIRMATION_NOT_PRESENTED");
    }
    if (ctx.turn.userTurnSeq <= proposal.deliveredAtUserTurnSeq) {
      throw new ToolRejection("CONFIRMATION_REQUIRES_USER_REPLY");
    }
    return { answer, proposal };
  });

  const newVersion = state.version + 1;
  for (const { answer, proposal } of targets) {
    answer.confirmed = {
      value: proposal.value,
      proposalId: proposal.proposalId,
      confirmedVersion: newVersion,
      confirmedByToolCallId: ctx.toolCallId,
    };
    answer.status = "confirmed";
    answer.proposed = null;
    markHistory(state, proposal.proposalId, "confirmed");
  }
  state.version = newVersion;
  state.updatedAt = ctx.now.toISOString();
  return {
    confirmed: targets.map(({ proposal }) => ({
      fieldId: proposal.fieldId,
      proposalId: proposal.proposalId,
      value: proposal.value,
      status: "confirmed",
    })),
  };
}

function markHistory(state: ApplicationState, proposalId: string, status: Proposal["status"]) {
  const entry = state.proposalHistory.find((p) => p.proposalId === proposalId);
  if (entry) entry.status = status;
}

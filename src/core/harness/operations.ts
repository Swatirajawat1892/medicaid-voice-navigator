import { normalizeFieldValue } from "../form-engine/field-catalog";
import type { ApplicationState, Proposal, ProposalEvidence } from "../state/types";
import { evaluateEvidence, evaluateProposalSupport, type ConfirmationEvidence, type EvidenceDecision } from "./confirmation-evidence";
import { spellOut } from "./name-evidence";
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
  /** Server-derived user evidence (required for proposals and confirmations). */
  evidence?: ConfirmationEvidence;
  /** Set by proposeAnswers/confirmAnswers so the executor can record it (metadata only). */
  onEvidenceDecision?: (decision: EvidenceDecision) => void;
  now: Date;
  newProposalId: () => string;
}

function assertUniqueFields(fieldIds: string[]) {
  if (new Set(fieldIds).size !== fieldIds.length) throw new ToolRejection("AMBIGUOUS_REQUEST");
}

/** Mutates the draft state. Throws ToolRejection with no partial effects (draft is discarded). */
/**
 * Proposal policy (TASK-002.2, server-enforced): the value must be supported by
 * the user's own accepted words (or deliberate typed input) as the applicant's
 * first name. An invented, introductory, third-party or unverifiable value is
 * rejected without any state change.
 */
export function proposeAnswers(state: ApplicationState, args: ProposeAnswersArgs, ctx: OperationContext) {
  assertUniqueFields(args.answers.map((a) => a.fieldId));
  const normalized = args.answers.map((a, i) => {
    const value = normalizeFieldValue(a.fieldId, a.value);
    if (value === null) throw new ToolRejection("INVALID_VALUE", { fields: [`answers.${i}.value`] });
    const answer = state.answers[a.fieldId];
    if (!answer) throw new ToolRejection("UNKNOWN_FIELD");
    if (answer.status === "confirmed") throw new ToolRejection("ALREADY_CONFIRMED", { fields: [`answers.${i}.fieldId`] });
    const support = evaluateProposalSupport(ctx.evidence, value);
    ctx.onEvidenceDecision?.({ verdict: support.verdict === "supported" ? "affirmative" : support.verdict === "unsupported" ? "negative" : "uncertain", reason: support.reason.split(":")[0]! });
    if (support.verdict === "unsupported") throw new ToolRejection("PROPOSAL_NOT_SUPPORTED", { reason: support.reason, fields: [`answers.${i}.value`] });
    if (support.verdict === "uncertain") {
      const spelling = support.resolution?.status === "ambiguous" || support.reason.startsWith("heard_differently");
      throw new ToolRejection(spelling ? "PROPOSAL_SPELLING_UNCERTAIN" : "PROPOSAL_EVIDENCE_UNCERTAIN", { reason: support.reason, fields: [`answers.${i}.value`] });
    }
    // Record the resolved candidate (the user's own spelling can override a
    // misheard spoken form); keep the raw evidence separately.
    const resolved = normalizeFieldValue(a.fieldId, support.value ?? value) ?? value;
    const r = support.resolution;
    const evidence: ProposalEvidence = {
      source: ctx.evidence?.kind === "typed" ? "typed" : (r?.source ?? "spoken"),
      spoken: r?.spoken ?? null,
      spelled: r?.spelled ?? null,
      overrodeModelValue: resolved !== value,
      userTurnSeqs: r?.turnSeqs ?? [],
    };
    return { fieldId: a.fieldId, value: resolved, evidence };
  });

  const newVersion = state.version + 1;
  const created: Proposal[] = normalized.map(({ fieldId, value, evidence }) => {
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
      evidence,
    };
    answer.proposed = proposal;
    answer.status = "proposed";
    state.proposalHistory.push({ ...proposal });
    return proposal;
  });

  state.version = newVersion;
  state.updatedAt = ctx.now.toISOString();
  const first = created[0]!;
  return {
    proposals: created.map((p) => ({ proposalId: p.proposalId, fieldId: p.fieldId, value: p.value, spelled: spellOut(p.value), status: "proposed" })),
    ...(first.evidence?.overrodeModelValue ? { note: `Recorded the name as the user spelled it: ${first.value}.` } : {}),
    nextStep: `Say only: "I have ${first.value}, spelled ${spellOut(first.value)}. Is that right?" Then wait for the user's answer.`,
  };
}

/**
 * Confirmation policy (server-enforced, independent of what the model claims):
 * - the proposal must be the current pending one;
 * - on-screen confirmation (ui_click) is explicit and sufficient;
 * - otherwise its read-back must have been delivered without interruption, the
 *   call must come from a response to a user turn finalized after that
 *   delivery, and the user's own words since the read-back must be clearly
 *   affirmative (negative or uncertain evidence never confirms).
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
    if (ctx.evidence?.kind === "ui_click") {
      ctx.onEvidenceDecision?.({ verdict: "affirmative", reason: "ui_click" });
      return { answer, proposal };
    }
    if (proposal.presentation === "interrupted") throw new ToolRejection("CONFIRMATION_PROMPT_INTERRUPTED");
    if (proposal.presentation === "not_presented" || proposal.deliveredAtUserTurnSeq === null) {
      throw new ToolRejection("CONFIRMATION_NOT_PRESENTED");
    }
    if (ctx.turn.userTurnSeq <= proposal.deliveredAtUserTurnSeq) {
      throw new ToolRejection("CONFIRMATION_REQUIRES_USER_REPLY");
    }
    const decision = evaluateEvidence(ctx.evidence, proposal.deliveredAtUserTurnSeq, proposal.value);
    ctx.onEvidenceDecision?.(decision);
    if (decision.verdict === "negative") throw new ToolRejection("CONFIRMATION_NOT_AFFIRMATIVE", { reason: decision.reason });
    if (decision.verdict === "uncertain") throw new ToolRejection("CONFIRMATION_EVIDENCE_UNCERTAIN", { reason: decision.reason });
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

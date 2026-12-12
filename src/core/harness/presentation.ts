import type { ApplicationState } from "../state/types";

export type PresentationOutcome = "delivered" | "interrupted";

/**
 * Applies the observed outcome of one assistant response to pending
 * proposals created at or before the state version current when that response
 * began (proposals the response could have read back).
 *
 * - delivered: the response's audio fully played out (voice) or its text
 *   completed (studio). With `onlyProposalIds`, only proposals the response
 *   actually read back are marked delivered.
 * - interrupted: the user barged in; every eligible pending proposal is fenced
 *   (conservative) until a later read-back is delivered.
 *
 * Confirmed answers are never touched: an interruption does not roll back
 * committed facts. Does not change the state version (no answer changed).
 */
export function applyPresentation(
  state: ApplicationState,
  input: { outcome: PresentationOutcome; versionAtResponseStart: number; userTurnSeq: number; onlyProposalIds?: string[] },
): string[] {
  const affected: string[] = [];
  for (const answer of Object.values(state.answers)) {
    const proposal = answer.proposed;
    if (!proposal || proposal.status !== "pending") continue;
    if (proposal.createdVersion > input.versionAtResponseStart) continue;
    if (input.outcome === "delivered") {
      if (input.onlyProposalIds && !input.onlyProposalIds.includes(proposal.proposalId)) continue;
      proposal.presentation = "delivered";
      proposal.deliveredAtUserTurnSeq = input.userTurnSeq;
    } else {
      proposal.presentation = "interrupted";
      proposal.deliveredAtUserTurnSeq = null;
    }
    affected.push(proposal.proposalId);
  }
  return affected;
}

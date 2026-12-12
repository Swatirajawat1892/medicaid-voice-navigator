import type { TurnContext } from "./operations";

/**
 * Text (Studio) turn model: each agent run answers one user message. When a
 * new run is first observed, the previous run's text output is complete, so
 * proposals it could have read back count as delivered, and the new run is a
 * later user turn. Text cannot be barged into, so runs are never stale.
 *
 * Limitation (documented): the Studio sandbox is one shared session; parallel
 * Studio threads share its state.
 */
export class StudioTurnTracker {
  private lastRunId: string | null = null;
  private userTurnSeq = 0;

  /**
   * Returns the turn context for a run and, when the run is new, the
   * presentation update to apply for the previous run.
   */
  observeRun(runId: string, currentVersion: number): {
    turn: TurnContext;
    deliveredPrevious: { versionAtResponseStart: number; userTurnSeq: number } | null;
  } {
    let deliveredPrevious: { versionAtResponseStart: number; userTurnSeq: number } | null = null;
    if (runId !== this.lastRunId) {
      if (this.lastRunId !== null) {
        deliveredPrevious = { versionAtResponseStart: currentVersion, userTurnSeq: this.userTurnSeq };
      }
      this.userTurnSeq += 1;
      this.lastRunId = runId;
    }
    return {
      turn: { turnId: `studio_turn_${this.userTurnSeq}`, responseId: runId, userTurnSeq: this.userTurnSeq, stale: false },
      deliveredPrevious,
    };
  }
}

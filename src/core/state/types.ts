/**
 * Application state model (TASK-002 minimal slice). Candidate (proposed) and
 * confirmed values are stored separately; a proposal never becomes confirmed
 * without an explicit, policy-checked confirm operation.
 */

export type Channel = "voice" | "studio";

/** Server-resolved identity for one execution. Never built from model output. */
export interface TrustedScope {
  sessionId: string;
  applicationId: string;
  actorId: string;
  channel: Channel;
}

export type AnswerStatus = "unanswered" | "proposed" | "confirmed";

/**
 * Whether the assistant's read-back of a proposal actually reached the user.
 * - not_presented: no assistant output since the proposal was created.
 * - delivered: an assistant response that started after the proposal finished
 *   playing (voice) or completed (text) without interruption.
 * - interrupted: the latest such response was cut off by the user; the
 *   confirmation context is fenced until a later response is delivered.
 */
export type PresentationStatus = "not_presented" | "delivered" | "interrupted";

export interface Proposal {
  proposalId: string;
  fieldId: string;
  value: string;
  status: "pending" | "superseded" | "confirmed";
  createdVersion: number;
  createdByToolCallId: string;
  createdInTurnId: string;
  presentation: PresentationStatus;
  /** User-turn sequence at which delivery was observed; a confirmation needs a later user turn. */
  deliveredAtUserTurnSeq: number | null;
  /** How the value was established (TASK-002.3); raw evidence kept apart from the value. Synthetic data only. */
  evidence?: ProposalEvidence;
}

export interface ProposalEvidence {
  source: "spoken" | "spelled" | "typed";
  /** The spoken name as transcribed (may be misheard). */
  spoken: string | null;
  /** Letters as spelled by the user, uppercase. */
  spelled: string | null;
  /** The recorded value differs from what the model proposed (spelling won). */
  overrodeModelValue: boolean;
  userTurnSeqs: number[];
}

export interface ConfirmedAnswer {
  value: string;
  proposalId: string;
  confirmedVersion: number;
  confirmedByToolCallId: string;
}

export interface AnswerState {
  fieldId: string;
  status: AnswerStatus;
  /** Current pending proposal, if any. */
  proposed: Proposal | null;
  confirmed: ConfirmedAnswer | null;
}

export interface ApplicationState {
  sessionId: string;
  applicationId: string;
  actorId: string;
  version: number;
  answers: Record<string, AnswerState>;
  /** Full proposal history (superseded/confirmed kept for audit). */
  proposalHistory: Proposal[];
  updatedAt: string;
}

export type ExecutionOutcome = "executed" | "replayed" | "rejected";

/** Metadata-only execution record: no argument or answer values. */
export interface ExecutionEvent {
  eventId: string;
  sessionId: string;
  applicationId: string;
  channel: Channel;
  turnId: string;
  responseId: string | null;
  toolCallId: string;
  toolName: string;
  outcome: ExecutionOutcome;
  code: string | null;
  fieldIds: string[];
  /** Confirmation evidence summary, e.g. "utterances:affirmative" (no content). */
  evidence: string | null;
  versionBefore: number;
  versionAfter: number;
  durationMs: number;
  at: string;
}

export interface IdempotencyRecord {
  argsHash: string;
  result: unknown;
}

/** Everything a transaction may read or change for one session. */
export interface SessionRecord {
  state: ApplicationState;
  idempotency: Record<string, IdempotencyRecord>;
  events: ExecutionEvent[];
}

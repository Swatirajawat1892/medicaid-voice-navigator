import type { UtteranceTurn } from "../../core/harness/confirmation-evidence";
import type { Selection } from "../../core/voice/selection";
import type { TurnContext } from "../../core/harness/operations";
import type { ResponseRecord } from "../../core/harness/voice-turn-tracker";
import type { TimelineEntry } from "./voice-session-controller";

/** Why a reply is requested. "clarify": the last audio was unclear; "resume": noise cut the assistant off. */
export type ResponseKind = "greeting" | "turn" | "clarify" | "resume" | "continuation";

/** Options for response.create; undefined means the session's defaults. */
export interface ResponsePlan {
  response?: Record<string, unknown>;
  /** The reply must start with a tool call, because the user gave an answer. */
  forced: boolean;
  /** Remove the user's last audio from the model's memory. */
  forget?: boolean;
  /** The part of the conversation this reply needs. Without it: what `response` says, by default everything. */
  select?: Selection;
}

export interface Unclear { attempt: number; last: boolean }

export interface BackendCall {
  name: string;
  arguments: string;
  callId: string;
  responseId: string;
  turn: TurnContext;
  /** Accepted user turns up to the one the reply answers. */
  turns: UtteranceTurn[];
}
export interface BackendResult {
  output: unknown;
  /** For the timeline: metadata only. */
  entry: Partial<TimelineEntry>;
  /** False if the call was ignored because the user said something newer. */
  applied: boolean;
}

/**
 * What a voice session talks about. VoiceSessionController owns turn taking,
 * the input gate, interruption and playback; everything about questions,
 * answers and saving is behind this interface. Implementations: the isolated
 * first-name test (first-name-backend.ts) and a saved application
 * (application-backend.ts).
 */
export interface ConversationBackend {
  /** Replies may name the items they need, so tool results need IDs that can be referenced. */
  readonly selectsContext?: boolean;
  /** State version when a reply starts. */
  version(): Promise<number>;
  /** `unclear`, for "clarify": how many unclear turns in a row this is, and whether no further one will be answered. */
  planResponse(kind: ResponseKind, turns: UtteranceTurn[], unclear?: Unclear): ResponsePlan | Promise<ResponsePlan>;
  onResponseStarted?(responseId: string, basisTurn: number): void;
  /** The user stopped in the middle of a phone number or email address: wait a moment for the rest before replying. */
  waitsForMore?(turns: UtteranceTurn[]): string | null;
  /** A name is being spelled: the input gate takes "M." for a letter. */
  expectsSpelling?(): boolean;
  /** What is being asked about now: question, person and a change being asked for. Unclear turns are counted for one of these. */
  recoveryScope?(): string | null;
  /** IDs of pending values this reply reads back. */
  readBackIds(responseId: string, transcript: string, hasAudio: boolean): Promise<string[]>;
  /** Asked after every reply: it left out something the user must hear, so request one more. Must be bounded. */
  wantsAnotherReply?(reply: { responseId: string; status: ResponseRecord["status"]; hasAudio: boolean; toolCalls: boolean }): boolean;
  /** A reply finished playing or was cut off. Returns whether a read-back was affected. */
  onPlayback(record: ResponseRecord, outcome: "delivered" | "interrupted", currentTurn: number): Promise<boolean>;
  execute(call: BackendCall): Promise<BackendResult>;
  /** The page saved a change: does it concern what is being asked right now? */
  onApplicationChanged?(): Promise<"none" | "quiet" | "obsolete">;
  /** A call whose reply was cancelled. Nothing is executed. */
  onCancelledCall(call: Omit<BackendCall, "turns">): Promise<void>;
}

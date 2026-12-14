/** Browser-side mirror of GET /voice/sessions/:id/state (backend-owned). */
export interface FieldView {
  fieldId: string;
  label: string;
  status: "unanswered" | "proposed" | "confirmed";
  proposed: { proposalId: string; value: string; presentation: "not_presented" | "delivered" | "interrupted"; createdVersion: number } | null;
  confirmed: { proposalId: string; value: string; confirmedVersion: number } | null;
}

export interface ExecutionEventView {
  eventId: string;
  turnId: string;
  responseId: string | null;
  toolCallId: string;
  toolName: string;
  outcome: "executed" | "replayed" | "rejected";
  code: string | null;
  versionBefore: number;
  versionAfter: number;
  durationMs: number;
  at: string;
}

export interface TimelineView {
  seq: number;
  atMs: number;
  kind: string;
  responseId?: string;
  turnId?: string;
  toolCallId?: string;
  toolName?: string;
  status?: string;
  reason?: string;
  code?: string;
  durationMs?: number;
  version?: number;
  sinceSpeechStoppedMs?: number;
}

export interface SessionSnapshot {
  session: {
    sessionId: string;
    applicationId: string;
    status: string;
    endReason: string | null;
    sidebandStatus: string;
    reconnectAttempts: number;
    model: string;
    voice: string;
    turnDetection: string;
    mode: VoiceMode;
    input: {
      gate: boolean;
      bargeIn: string;
      noiseReduction: string;
      vadThreshold: number | null;
      vadSilenceMs: number | null;
      vadPrefixMs: number | null;
      rejectedInARow: number;
      levelGateDb: number | null;
    };
    expiresAt: string;
  };
  application: { version: number; updatedAt: string; fields: FieldView[] } | null;
  executionEvents: ExecutionEventView[];
  timeline: TimelineView[];
  clientMetrics: { kind: string; valueMs: number; responseId?: string; atMs: number }[];
  inputTurns: InputTurnView[];
}

export type VoiceMode = "hands_free" | "push_to_talk";

/** Server gate decision for one user audio item (no transcript text). */
export interface InputTurnView {
  turnId: string | null;
  itemId: string | null;
  speechIndex: number;
  state: "speaking" | "committed" | "accepted" | "rejected";
  reason: string | null;
  bargedIn: boolean;
  levelDb: number | null;
}

/** Actual microphone processing reported by the browser (MediaTrackSettings subset). */
export interface MicSettings {
  echoCancellation: boolean | null;
  noiseSuppression: boolean | null;
  autoGainControl: boolean | null;
  sampleRate: number | null;
  channelCount: number | null;
}

export type Phase = "idle" | "requesting_mic" | "connecting" | "connected" | "ending" | "ended" | "error";


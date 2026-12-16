/** Browser-side mirror of GET /voice/sessions/:id/state (backend-owned). */
export interface FieldView {
  fieldId: string;
  label: string;
  status: "unanswered" | "proposed" | "confirmed";
  proposed: {
    proposalId: string;
    value: string;
    presentation: "not_presented" | "delivered" | "interrupted";
    createdVersion: number;
    evidence?: { source: "spoken" | "spelled" | "typed"; spoken: string | null; spelled: string | null; overrodeModelValue: boolean } | null;
  } | null;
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
  evidence?: string | null;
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

export interface InputTurnView {
  turnId: string;
  itemId: string;
  committedAtMs: number;
  speechMs: number | null;
  transcriptStatus: "pending" | "completed" | "failed" | "timeout";
  transcriptLatencyMs: number | null;
  minTokenProb: number | null;
  qualityFlags: string[];
  decision: "pending" | "accepted" | "rejected" | "clarify";
  reason: string | null;
  interruptedAssistant: boolean;
  responseId: string | null;
  itemState: string;
  textReplace?: string;
  forcedPropose?: boolean;
}

export interface AudioConfigView {
  transcriptionModel: string;
  transcriptionPrompt: string;
  turnDetection: string;
  vadThreshold: number | null;
  vadSilenceMs: number | null;
  vadPrefixPaddingMs: number | null;
  noiseReduction: string;
  mic: { echoCancellation: boolean; noiseSuppression: boolean; autoGainControl: boolean };
  inputGate: "guarded" | "off";
  inputMode: "audio" | "text";
  transcriptWaitMs: number;
}

export interface ClientAudioReport {
  audioTracks: number;
  liveAudioTracks: number;
  peerConnections: number;
  settings: {
    echoCancellation: boolean | null;
    noiseSuppression: boolean | null;
    autoGainControl: boolean | null;
    sampleRate: number | null;
    channelCount: number | null;
  };
  requested: { echoCancellation: boolean; noiseSuppression: boolean; autoGainControl: boolean };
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
    expiresAt: string;
    appBuild: string;
    audio: AudioConfigView;
    providerAudio: Record<string, unknown> | null;
    clientAudio: (ClientAudioReport & { atMs: number }) | null;
  };
  inputTurns: InputTurnView[];
  /** Saved application: what the conversation is about. No answers. */
  conversation?: {
    revision: number;
    kind: "answer" | "confirm" | "review" | "add" | "more" | "done";
    key: string | null;
    listId: string | null;
    prompt: string | null;
    personId: string | null;
    readBack: "needed" | "delivered" | null;
    /** "failed": the assistant did not manage to ask the question. */
    delivery?: "ok" | "failed";
    /** Answers heard but not confirmed by voice after several tries: confirmed with a button. */
    confirmOnScreen?: string[];
    /** Questions whose answers are read back together now. */
    group?: string[];
    saving: "ok" | "unclear";
    started: boolean;
  } | null;
  application: { version: number; updatedAt: string; fields: FieldView[] } | null;
  executionEvents: ExecutionEventView[];
  timeline: TimelineView[];
  clientMetrics: { kind: string; valueMs: number; responseId?: string; atMs: number }[];
}

export type Phase = "idle" | "requesting_mic" | "connecting" | "connected" | "ending" | "ended" | "error";


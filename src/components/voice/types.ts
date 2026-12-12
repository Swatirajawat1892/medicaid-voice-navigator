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
    expiresAt: string;
  };
  application: { version: number; updatedAt: string; fields: FieldView[] } | null;
  executionEvents: ExecutionEventView[];
  timeline: TimelineView[];
  clientMetrics: { kind: string; valueMs: number; responseId?: string; atMs: number }[];
}

export type Phase = "idle" | "requesting_mic" | "connecting" | "connected" | "ending" | "ended" | "error";

export interface TranscriptItem {
  id: string;
  role: "user" | "assistant";
  text: string;
  final: boolean;
  interrupted: boolean;
}

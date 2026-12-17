/**
 * What the rest of the application knows about observability. No Mastra,
 * storage or exporter types: the voice runtime works the same without any of
 * them. Nothing here may throw, block or change a result.
 */

/** A metadata-only diagnostic event (TimelineEntry and ConversationEvent both fit). Never words, answers or names. */
export interface DiagnosticEvent {
  kind: string;
  [key: string]: string | number | boolean | undefined;
}

/** Token counts exactly as the provider reported them. */
export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  inputText: number;
  inputAudio: number;
  /** Part of the input that was served from the provider's cache. */
  cached: number;
  cachedAudio: number;
  /**
   * What the provider did not say. "unknown": how much of `cached` was text and how much audio, so `cachedAudio` means
   * nothing. "cached_only": the same, but `inputText` and `inputAudio` were recorded after the cached part was taken out.
   */
  cacheSplit?: "unknown" | "cached_only";
  outputText: number;
  outputAudio: number;
  /** As reported, only to notice when the parts do not add up to it. */
  totalTokens?: number;
}
export type ProviderUsage = { for: "response"; responseId: string; usage: TokenUsage } | { for: "transcription"; itemId: string; usage: TokenUsage };

export interface VoiceSessionInfo {
  sessionId: string;
  savedApplication: boolean;
  model: string;
  /** As asked for. "default": nothing was sent. */
  reasoningEffort?: string | undefined;
  transcriptionModel: string;
  interruptionMode?: "controlled" | "provider" | undefined;
  confirmationMode?: "grouped" | "immediate" | undefined;
  /** How much of the conversation a reply sees (TASK-COST-002). */
  contextMode?: "full" | "bounded" | undefined;
  /** Only to add up the calls of one application. Never the application's own ID (see applicationRef). */
  applicationRef?: string | undefined;
}

/** Observes one voice session. */
export interface VoiceTelemetry {
  event(e: DiagnosticEvent): void;
  usage(u: ProviderUsage): void;
  /** Measured in the browser. */
  clientMetric(m: { kind: string; valueMs: number; responseId?: string | undefined }): void;
  /** The same backend, with its planning and tool calls timed. */
  backend<T extends object>(backend: T): T;
}

export interface Telemetry {
  readonly enabled: boolean;
  voiceSession(info: VoiceSessionInfo): VoiceTelemetry;
}

const NO_VOICE: VoiceTelemetry = { event: () => undefined, usage: () => undefined, clientMetric: () => undefined, backend: (b) => b };
/** Used when observability is off or its storage cannot be opened. */
export const NO_TELEMETRY: Telemetry = { enabled: false, voiceSession: () => NO_VOICE };

import type { RealtimeSessionCreateRequest } from "openai/resources/realtime/realtime";
import type { ReasoningEffort } from "../../config/realtime-models";
import { buildAssistantInstructions } from "../../core/harness/instructions";
import { TOOL_SPECS, toolParametersJsonSchema, type ToolName } from "../../core/harness/tool-specs";
import type { ApplicationState } from "../../core/state/types";

export type TranscriptionPromptMode = "neutral" | "domain" | "none";
export type NoiseReductionMode = "off" | "near_field" | "far_field";
export type InputGateMode = "guarded" | "off";
export type InputMode = "audio" | "text";

export interface VoiceConfig {
  model: string;
  /** Unset: not sent, the provider's default applies. */
  reasoningEffort?: ReasoningEffort;
  voice: string;
  transcriptionModel: string; // "off" disables input transcription
  turnDetection: "server_vad" | "semantic_vad";
  transcriptionPrompt?: TranscriptionPromptMode;
  /** server_vad only. */
  vadThreshold?: number;
  vadSilenceMs?: number | null;
  vadPrefixPaddingMs?: number;
  noiseReduction?: NoiseReductionMode;
  /** Browser getUserMedia autoGainControl (echo cancellation and noise suppression stay on). */
  micAutoGainControl?: boolean;
  inputGate?: InputGateMode;
  inputMode?: InputMode;
  transcriptWaitMs?: number;
  /**
   * Saved applications only. "controlled": the page passes sounds on only once
   * they are clearly speech while the assistant talks. The provider's own
   * setting is no help: over WebRTC it clears the audio at any detected sound,
   * even with interrupt_response: false (measured, TASK-003D.2).
   */
  interruption?: "provider" | "controlled";
}

/**
 * TASK-002.1 domain prompt. Kept selectable for comparison only: it lists the
 * expected answers ("yes", "correct", "that's right"), and on silence and noise
 * the transcriber produced exactly those phrases (TASK-002.2 evaluation).
 */
export const DOMAIN_TRANSCRIPTION_PROMPT =
  "An English conversation in which a person applies for Ohio Medicaid. Expect personal first names, sometimes spelled letter by letter, short answers such as yes, no, yeah, nope, correct, that's right, and hesitations such as um and uh. Write in English using Latin letters.";

/** Neutral verbatim instruction: no expected answers, no completion. */
export const NEUTRAL_TRANSCRIPTION_PROMPT =
  "Transcribe audible English speech faithfully and verbatim. Preserve spoken names and spelling. Do not infer an expected answer or complete unfinished sentences. Do not invent words from unintelligible sounds or silence.";

export function transcriptionPromptText(mode: TranscriptionPromptMode | undefined): string | null {
  if (mode === "domain") return DOMAIN_TRANSCRIPTION_PROMPT;
  if (mode === "none") return null;
  return NEUTRAL_TRANSCRIPTION_PROMPT;
}

/** Browser microphone constraints (sent to the browser with the session). */
export function micConstraints(config: VoiceConfig) {
  return { echoCancellation: true, noiseSuppression: true, autoGainControl: config.micAutoGainControl ?? true } as const;
}

/** Effective, secret-free audio configuration for diagnostics. */
export function describeAudioConfig(config: VoiceConfig) {
  return {
    transcriptionModel: config.transcriptionModel,
    transcriptionPrompt: config.transcriptionModel === "off" ? "n/a" : (config.transcriptionPrompt ?? "neutral"),
    turnDetection: config.turnDetection,
    vadThreshold: config.turnDetection === "server_vad" ? (config.vadThreshold ?? 0.5) : null,
    vadSilenceMs: config.turnDetection === "server_vad" ? (config.vadSilenceMs ?? 500) : null,
    vadPrefixPaddingMs: config.turnDetection === "server_vad" ? (config.vadPrefixPaddingMs ?? 300) : null,
    noiseReduction: config.noiseReduction ?? "far_field",
    mic: micConstraints(config),
    inputGate: config.inputGate ?? "guarded",
    inputMode: config.inputMode ?? "audio",
    transcriptWaitMs: config.transcriptWaitMs ?? 2500,
    interruption: config.interruption ?? "controlled",
  };
}

/**
 * Session object sent with POST /v1/realtime/calls (shape per openai@7.74.0
 * RealtimeSessionCreateRequest). Tools are generated from the same Zod specs
 * the executor validates against.
 */
export function buildRealtimeSession(config: VoiceConfig, state: ApplicationState | { instructions: string }): RealtimeSessionCreateRequest {
  // A saved application sends its instructions and tools with every reply (TASK-003D).
  const own = "instructions" in state ? state : null;
  const tools = own ? [] : (Object.keys(TOOL_SPECS) as ToolName[]).map((name) => ({
    type: "function" as const,
    name,
    description: TOOL_SPECS[name].description,
    parameters: toolParametersJsonSchema(name),
  }));
  const prompt = transcriptionPromptText(config.transcriptionPrompt);
  // Guarded mode: VAD never creates a response by itself; the server input gate
  // requests one per accepted turn. Interruption (barge-in) stays automatic:
  // per the SDK docs, interrupt_response is independent of create_response.
  const createResponse = (config.inputGate ?? "guarded") === "off";
  const noiseReduction = config.noiseReduction ?? "far_field";
  return {
    type: "realtime",
    model: config.model,
    ...(config.reasoningEffort ? { reasoning: { effort: config.reasoningEffort } } : {}),
    instructions: "instructions" in state ? state.instructions : buildAssistantInstructions("voice", state),
    output_modalities: ["audio"],
    // Token logprobs let the server and UI flag low-confidence user transcripts.
    ...(config.transcriptionModel !== "off" ? { include: ["item.input_audio_transcription.logprobs" as const] } : {}),
    audio: {
      input: {
        noise_reduction: noiseReduction === "off" ? null : { type: noiseReduction },
        ...(config.transcriptionModel !== "off"
          ? { transcription: { model: config.transcriptionModel, language: "en", ...(prompt ? { prompt } : {}) } }
          : {}),
        // Interruption: in WebRTC the server cancels the in-flight response and
        // clears unplayed output audio when speech starts (interrupt_response).
        turn_detection:
          config.turnDetection === "semantic_vad"
            ? { type: "semantic_vad", eagerness: "auto", create_response: createResponse, interrupt_response: true }
            : {
                type: "server_vad",
                create_response: createResponse,
                interrupt_response: true,
                threshold: config.vadThreshold ?? 0.5,
                prefix_padding_ms: config.vadPrefixPaddingMs ?? 300,
                silence_duration_ms: config.vadSilenceMs ?? 500,
              },
      },
      output: { voice: config.voice },
    },
    tools,
    tool_choice: "auto",
    // One tool call per response keeps propose/confirm ordering unambiguous.
    parallel_tool_calls: false,
  };
}

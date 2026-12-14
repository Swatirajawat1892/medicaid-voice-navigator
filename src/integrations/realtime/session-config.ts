import type { RealtimeSessionCreateRequest } from "openai/resources/realtime/realtime";
import { buildAssistantInstructions } from "../../core/harness/instructions";
import { TOOL_SPECS, toolParametersJsonSchema, type ToolName } from "../../core/harness/tool-specs";
import type { ApplicationState } from "../../core/state/types";
import type { VoiceMode } from "../../core/voice/input-gate";

export type NoiseReduction = "near_field" | "far_field" | "off";
export type BargeInPolicy = "immediate" | "after_accept";

export interface VoiceConfig {
  model: string;
  voice: string;
  transcriptionModel: string; // "off" disables input transcription
  /** Domain prompt for transcription (default on; off only for baseline comparison). */
  transcriptionPrompt?: boolean;
  turnDetection: "server_vad" | "semantic_vad";
  /** server_vad tuning (provider defaults: 0.5 / 500 ms / 300 ms). */
  vadThreshold?: number | null;
  vadSilenceMs?: number | null;
  vadPrefixMs?: number | null;
  /** OpenAI input noise reduction, applied server-side before VAD and transcription. */
  noiseReduction?: NoiseReduction;
  /**
   * Input acceptance gate (TASK-002.2). On: VAD never creates or interrupts a
   * response by itself; the server accepts a user turn first. Off: TASK-002.1
   * behaviour (create_response and interrupt_response true).
   */
  inputGate?: boolean;
  /** With the gate on: cut the assistant off at speech start, or only once the turn is accepted. */
  bargeIn?: BargeInPolicy;
  /** Hands-free: reject segments this many dB quieter than the user's accepted turns (0 = off). */
  levelGateDb?: number;
}

export type SessionVoiceMode = VoiceMode;

/**
 * Domain context for user-speech transcription. In the TASK-002.1 evaluation
 * this prompt removed wrong-script output (Han, Devanagari) and reduced mean
 * WER for gpt-4o-mini-transcribe; with gpt-4o-transcribe accuracy was equal.
 */
export const TRANSCRIPTION_PROMPT =
  "An English conversation in which a person applies for Ohio Medicaid. Expect personal first names, sometimes spelled letter by letter, short answers such as yes, no, yeah, nope, correct, that's right, and hesitations such as um and uh. Write in English using Latin letters.";

/**
 * Session object sent with POST /v1/realtime/calls (shape per openai@7.74.0
 * RealtimeSessionCreateRequest). Tools are generated from the same Zod specs
 * the executor validates against.
 */
export function buildRealtimeSession(config: VoiceConfig, state: ApplicationState, mode: VoiceMode = "hands_free"): RealtimeSessionCreateRequest {
  const tools = (Object.keys(TOOL_SPECS) as ToolName[]).map((name) => ({
    type: "function" as const,
    name,
    description: TOOL_SPECS[name].description,
    parameters: toolParametersJsonSchema(name),
  }));
  const gate = config.inputGate !== false;
  // Gate on: VAD still detects, commits and transcribes speech (verified live,
  // scripts/eval/realtime-probe.mjs), but responses and interruptions are the
  // server's decision. Push-to-talk: no VAD; the server commits on release.
  const auto = { create_response: !gate, interrupt_response: !gate };
  const turnDetection =
    mode === "push_to_talk"
      ? null
      : config.turnDetection === "semantic_vad"
        ? { type: "semantic_vad" as const, eagerness: "auto" as const, ...auto }
        : {
            type: "server_vad" as const,
            ...auto,
            ...(config.vadThreshold ? { threshold: config.vadThreshold } : {}),
            ...(config.vadSilenceMs ? { silence_duration_ms: config.vadSilenceMs } : {}),
            ...(config.vadPrefixMs ? { prefix_padding_ms: config.vadPrefixMs } : {}),
          };
  const noiseReduction = config.noiseReduction && config.noiseReduction !== "off" ? { type: config.noiseReduction } : null;

  return {
    type: "realtime",
    model: config.model,
    instructions: buildAssistantInstructions("voice", state),
    output_modalities: ["audio"],
    // Token logprobs let the server and UI flag low-confidence user transcripts.
    ...(config.transcriptionModel !== "off" ? { include: ["item.input_audio_transcription.logprobs" as const] } : {}),
    audio: {
      input: {
        ...(config.transcriptionModel !== "off"
          ? {
              transcription: {
                model: config.transcriptionModel,
                language: "en",
                ...(config.transcriptionPrompt !== false ? { prompt: TRANSCRIPTION_PROMPT } : {}),
              },
            }
          : {}),
        noise_reduction: noiseReduction,
        turn_detection: turnDetection,
      },
      output: { voice: config.voice },
    },
    tools,
    tool_choice: "auto",
    // One tool call per response keeps propose/confirm ordering unambiguous.
    parallel_tool_calls: false,
  };
}

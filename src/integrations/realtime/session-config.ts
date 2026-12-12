import type { RealtimeSessionCreateRequest } from "openai/resources/realtime/realtime";
import { buildAssistantInstructions } from "../../core/harness/instructions";
import { TOOL_SPECS, toolParametersJsonSchema, type ToolName } from "../../core/harness/tool-specs";
import type { ApplicationState } from "../../core/state/types";

export interface VoiceConfig {
  model: string;
  voice: string;
  transcriptionModel: string; // "off" disables input transcription
  turnDetection: "server_vad" | "semantic_vad";
  /** Optional server_vad silence_duration_ms override. */
  vadSilenceMs?: number | null;
}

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
export function buildRealtimeSession(config: VoiceConfig, state: ApplicationState): RealtimeSessionCreateRequest {
  const tools = (Object.keys(TOOL_SPECS) as ToolName[]).map((name) => ({
    type: "function" as const,
    name,
    description: TOOL_SPECS[name].description,
    parameters: toolParametersJsonSchema(name),
  }));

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
          ? { transcription: { model: config.transcriptionModel, language: "en", prompt: TRANSCRIPTION_PROMPT } }
          : {}),
        // Interruption: in WebRTC the server cancels the in-flight response and
        // clears unplayed output audio when speech starts (interrupt_response).
        turn_detection:
          config.turnDetection === "semantic_vad"
            ? { type: "semantic_vad", eagerness: "auto", create_response: true, interrupt_response: true }
            : {
                type: "server_vad",
                create_response: true,
                interrupt_response: true,
                ...(config.vadSilenceMs ? { silence_duration_ms: config.vadSilenceMs } : {}),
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

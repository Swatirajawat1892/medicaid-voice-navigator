import type { RealtimeSessionCreateRequest } from "openai/resources/realtime/realtime";
import { buildAssistantInstructions } from "../../core/harness/instructions";
import { TOOL_SPECS, toolParametersJsonSchema, type ToolName } from "../../core/harness/tool-specs";
import type { ApplicationState } from "../../core/state/types";

export interface VoiceConfig {
  model: string;
  voice: string;
  transcriptionModel: string; // "off" disables input transcription
  turnDetection: "server_vad" | "semantic_vad";
}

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
    audio: {
      input: {
        ...(config.transcriptionModel !== "off" ? { transcription: { model: config.transcriptionModel, language: "en" } } : {}),
        // Interruption: in WebRTC the server cancels the in-flight response and
        // clears unplayed output audio when speech starts (interrupt_response).
        turn_detection:
          config.turnDetection === "semantic_vad"
            ? { type: "semantic_vad", eagerness: "auto", create_response: true, interrupt_response: true }
            : { type: "server_vad", create_response: true, interrupt_response: true },
      },
      output: { voice: config.voice },
    },
    tools,
    tool_choice: "auto",
    // One tool call per response keeps propose/confirm ordering unambiguous.
    parallel_tool_calls: false,
  };
}

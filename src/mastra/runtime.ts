import { loadEnv } from "../config/env";
import { listWritableFields } from "../core/form-engine/field-catalog";
import { createExecutor } from "../core/harness/executor";
import { StudioTurnTracker } from "../core/harness/studio-turn-tracker";
import { InMemoryApplicationStateRepository } from "../core/state/in-memory-repository";
import type { TrustedScope } from "../core/state/types";
import { createRealtimeCallsApi } from "../integrations/realtime/openai-calls";
import { VoiceSessionManager } from "../integrations/realtime/voice-session-manager";

/**
 * Process-wide singletons for the persistent Mastra server. One repository
 * and one executor serve both the voice runtime and the Studio text agent.
 */
export const env = loadEnv(); // fails fast outside synthetic mode

export const repo = new InMemoryApplicationStateRepository();
export const execute = createExecutor({ repo });

/** Studio text agent works on one fixed, server-defined sandbox session. */
export const STUDIO_SCOPE: TrustedScope = {
  sessionId: "studio-sandbox",
  applicationId: "app_studio-sandbox",
  actorId: "studio-developer",
  channel: "studio",
};
export const studioTurns = new StudioTurnTracker();
export const studioReady = repo.createSession(STUDIO_SCOPE, listWritableFields().map((f) => f.fieldId));

export const voiceSessions = new VoiceSessionManager({
  repo,
  execute,
  api: env.OPENAI_API_KEY ? createRealtimeCallsApi(env.OPENAI_API_KEY) : null,
  config: {
    model: env.OPENAI_REALTIME_MODEL,
    voice: env.OPENAI_REALTIME_VOICE,
    transcriptionModel: env.OPENAI_TRANSCRIPTION_MODEL,
    turnDetection: env.VOICE_TURN_DETECTION,
    vadThreshold: env.VOICE_VAD_THRESHOLD,
    vadSilenceMs: env.VOICE_VAD_SILENCE_MS,
    vadPrefixMs: env.VOICE_VAD_PREFIX_MS,
    noiseReduction: env.VOICE_NOISE_REDUCTION,
    inputGate: env.VOICE_INPUT_GATE === "on",
    bargeIn: env.VOICE_BARGE_IN,
    levelGateDb: env.VOICE_LEVEL_GATE_DB,
  },
});
voiceSessions.startSweeper();

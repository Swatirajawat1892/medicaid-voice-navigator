import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { loadEnv, voiceConfigFromEnv } from "../config/env";
import { listWritableFields } from "../core/form-engine/field-catalog";
import { createExecutor } from "../core/harness/executor";
import { StudioTurnTracker } from "../core/harness/studio-turn-tracker";
import { InMemoryApplicationStateRepository } from "../core/state/in-memory-repository";
import type { TrustedScope } from "../core/state/types";
import { createRealtimeCallsApi } from "../integrations/realtime/openai-calls";
import { type SessionReport, VoiceSessionManager } from "../integrations/realtime/voice-session-manager";
import { telemetry } from "../observability";
import { applicationAccess } from "../server/applications/voice-runtime";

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

/** Metadata only. A problem with the file must never affect a call. */
function saveDiagnostics(dir: string, report: SessionReport) {
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, `voice-${new Date().toISOString().replace(/[:.]/g, "-")}.json`), JSON.stringify(report, null, 1));
  } catch {
    console.warn("Voice diagnostics could not be written.");
  }
}

export const voiceSessions = new VoiceSessionManager({
  repo,
  execute,
  api: env.OPENAI_API_KEY ? createRealtimeCallsApi(env.OPENAI_API_KEY) : null,
  config: voiceConfigFromEnv(env),
  applications: applicationAccess(env.VOICE_CONFIRMATION, env.VOICE_CONTEXT, env.VOICE_YES_NO),
  ...(env.VOICE_DIAGNOSTICS_DIR ? { onEnded: (report: SessionReport) => saveDiagnostics(env.VOICE_DIAGNOSTICS_DIR!, report) } : {}),
  ...(env.VOICE_TRANSCRIPTS_DIR ? { transcriptsDir: env.VOICE_TRANSCRIPTS_DIR } : {}),
  telemetry,
  confirmationMode: env.VOICE_CONFIRMATION,
  contextMode: env.VOICE_CONTEXT,
});
voiceSessions.startSweeper();

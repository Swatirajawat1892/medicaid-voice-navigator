import { z } from "zod";

/**
 * Environment contract. The demo is synthetic-only: no other mode exists, and
 * no live EMR adapter exists. Values outside the allowlist abort startup
 * instead of silently degrading to a real-data path.
 */

// Voices listed in openai@7.74.0 RealtimeAudioConfigOutput (verified 2026-12-12).
export const REALTIME_VOICES = [
  "alloy", "ash", "ballad", "coral", "echo", "sage", "shimmer", "verse", "marin", "cedar",
] as const;

const EnvSchema = z.object({
  APP_MODE: z.literal("synthetic").default("synthetic"),
  EMR_ADAPTER: z.literal("mock").default("mock"),
  MASTRA_BASE_URL: z.url().default("http://localhost:4111"),
  // Server-side only; must never reach the browser. Required to start voice.
  OPENAI_API_KEY: z.string().min(1).optional(),
  // Model IDs verified against GET /v1/models for the configured key on 2026-12-12.
  OPENAI_REALTIME_MODEL: z.string().regex(/^gpt-realtime[a-z0-9.-]*$/).default("gpt-realtime-2.1"),
  OPENAI_REALTIME_VOICE: z.enum(REALTIME_VOICES).default("marin"),
  // User-speech transcription: captions and confirmation evidence (never form
  // state). Default chosen by the TASK-002.1 evaluation; "off" disables it,
  // which makes voice confirmation evidence unavailable (on-screen Confirm only).
  OPENAI_TRANSCRIPTION_MODEL: z.string().min(1).default("gpt-4o-transcribe"),
  VOICE_TURN_DETECTION: z.enum(["server_vad", "semantic_vad"]).default("server_vad"),
  // Optional server_vad silence window override (provider default observed: 500 ms).
  VOICE_VAD_SILENCE_MS: z.coerce.number().int().min(200).max(2000).optional(),
  // Mastra model-router ID for the Studio text agent.
  MASTRA_AGENT_MODEL: z.string().regex(/^openai\/[a-z0-9.-]+$/).default("openai/gpt-5.4-mini"),
});

export type AppEnv = z.infer<typeof EnvSchema>;

export class EnvValidationError extends Error {
  constructor(public readonly issues: string[]) {
    super(`Invalid environment configuration:\n- ${issues.join("\n- ")}`);
    this.name = "EnvValidationError";
  }
}

export function loadEnv(source: Record<string, string | undefined> = process.env): AppEnv {
  // Only read known keys, and treat empty strings as unset.
  const keys = Object.keys(EnvSchema.shape) as (keyof typeof EnvSchema.shape)[];
  const cleaned = Object.fromEntries(
    keys.map((k) => [k, source[k]]).filter(([, v]) => v !== undefined && v !== ""),
  );
  const result = EnvSchema.safeParse(cleaned);
  if (!result.success) {
    // Report variable names and messages only, never values.
    throw new EnvValidationError(
      result.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`),
    );
  }
  return result.data;
}

/** Safe-to-display summary: no secret values, only presence flags. */
export function describeEnv(env: AppEnv) {
  return {
    appMode: env.APP_MODE,
    emrAdapter: env.EMR_ADAPTER,
    mastraBaseUrl: env.MASTRA_BASE_URL,
    openAiKeyConfigured: env.OPENAI_API_KEY !== undefined,
    realtimeModel: env.OPENAI_REALTIME_MODEL,
    realtimeVoice: env.OPENAI_REALTIME_VOICE,
    transcriptionModel: env.OPENAI_TRANSCRIPTION_MODEL,
    turnDetection: env.VOICE_TURN_DETECTION,
    vadSilenceMs: env.VOICE_VAD_SILENCE_MS ?? null,
    agentModel: env.MASTRA_AGENT_MODEL,
  };
}

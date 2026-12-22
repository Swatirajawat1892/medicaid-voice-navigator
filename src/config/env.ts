import { z } from "zod";
import { CONTEXT_MODES } from "../core/voice/selection";
import { APP_BUILD } from "./build";
import { REASONING_EFFORTS, supportsReasoning } from "./realtime-models";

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
  // Unset: not sent, so the provider uses its default ("low" on 2026-12-17). Only for models that take one.
  OPENAI_REALTIME_REASONING: z.enum(REASONING_EFFORTS).optional(),
  OPENAI_REALTIME_VOICE: z.enum(REALTIME_VOICES).default("marin"),
  // User-speech transcription: captions and confirmation evidence (never form
  // state). Default chosen by the TASK-002.1 evaluation; "off" disables it,
  // which makes voice confirmation evidence unavailable (on-screen Confirm only).
  OPENAI_TRANSCRIPTION_MODEL: z.string().min(1).default("gpt-4o-transcribe"),
  // Transcription prompt (TASK-002.2): "neutral" verbatim instruction, the
  // TASK-002.1 "domain" prompt (lists expected answers; biased silence toward
  // "Yes, that's right."), or "none".
  VOICE_TRANSCRIPTION_PROMPT: z.enum(["neutral", "domain", "none"]).default("neutral"),
  VOICE_TURN_DETECTION: z.enum(["server_vad", "semantic_vad"]).default("server_vad"),
  // server_vad tuning (provider defaults: threshold 0.5, prefix 300 ms, silence 500 ms).
  VOICE_VAD_THRESHOLD: z.coerce.number().min(0.3).max(0.95).default(0.5),
  VOICE_VAD_SILENCE_MS: z.coerce.number().int().min(200).max(2000).default(500),
  VOICE_VAD_PREFIX_PADDING_MS: z.coerce.number().int().min(0).max(1000).default(300),
  // Provider-side input noise reduction (before VAD and the model). far_field
  // (laptop/room microphones) chosen by the TASK-002.2 evaluation; near_field
  // suits headsets. "off" reproduces the TASK-002/002.1 baseline.
  VOICE_NOISE_REDUCTION: z.enum(["off", "near_field", "far_field"]).default("far_field"),
  // Browser getUserMedia autoGainControl. Echo cancellation and browser noise
  // suppression are always on.
  VOICE_MIC_AGC: z.enum(["on", "off"]).default("on"),
  // "guarded": no automatic responses; every committed user turn passes the
  // server input gate first. "off": TASK-002.1 behavior (VAD auto-responds).
  VOICE_INPUT_GATE: z.enum(["guarded", "off"]).default("guarded"),
  // Guarded mode only. "text": an accepted turn's audio item is replaced by its
  // validated transcript text before the response (audio output unchanged).
  VOICE_INPUT_MODE: z.enum(["audio", "text"]).default("audio"),
  // Saved applications: "controlled" holds sounds back in the browser while
  // the assistant speaks, until they are clearly speech; "provider" lets any
  // detected sound stop the assistant (before TASK-003D.2).
  VOICE_INTERRUPTION: z.enum(["controlled", "provider"]).default("controlled"),
  // Saved applications: "grouped" reads a few related answers back together
  // (forms/.../confirmation.ts), "immediate" each one on its own.
  VOICE_CONFIRMATION: z.enum(["grouped", "immediate"]).default("grouped"),
  // Saved applications: "answer" saves a clear, grounded yes or no to an ordinary
  // yes/no question without reading it back (forms/.../confirmation.ts lists the
  // ones that are always read back); "read_back" reads every answer back.
  VOICE_YES_NO: z.enum(["read_back", "answer"]).default("read_back"),
  // Saved applications, EXPERIMENTAL (TASK-COST-002): "bounded" sends each reply
  // only the parts of the conversation it needs; "full" all of it, as before.
  VOICE_CONTEXT: z.enum(CONTEXT_MODES).default("full"),
  // Max wait for a committed turn's transcript before the gate rejects it.
  VOICE_TRANSCRIPT_WAIT_MS: z.coerce.number().int().min(500).max(8000).default(2500),
  // Local diagnostics: a folder for one file per ended voice session (timings,
  // gate decisions, token probabilities). Never words, answers or names. Unset: none.
  VOICE_DIAGNOSTICS_DIR: z.string().min(1).optional(),
  // SYNTHETIC DEMO ONLY: a folder for one local transcript file per call (what was
  // said, and why answers were taken or refused). Set by the demo launcher; unset: none.
  VOICE_TRANSCRIPTS_DIR: z.string().min(1).optional(),
  // Mastra model-router ID for the Studio text agent.
  MASTRA_AGENT_MODEL: z.string().regex(/^openai\/[a-z0-9.-]+$/).default("openai/gpt-5.4-mini"),
}).refine((e) => !(e.VOICE_INPUT_GATE === "guarded" && e.OPENAI_TRANSCRIPTION_MODEL === "off"), {
  path: ["VOICE_INPUT_GATE"],
  message: "guarded input requires transcription (OPENAI_TRANSCRIPTION_MODEL must not be off)",
}).refine((e) => e.OPENAI_REALTIME_REASONING === undefined || supportsReasoning(e.OPENAI_REALTIME_MODEL), {
  path: ["OPENAI_REALTIME_REASONING"],
  message: "OPENAI_REALTIME_MODEL is not known to take a reasoning effort (src/config/realtime-models.ts)",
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
    realtimeReasoning: env.OPENAI_REALTIME_REASONING ?? "provider default",
    realtimeVoice: env.OPENAI_REALTIME_VOICE,
    transcriptionModel: env.OPENAI_TRANSCRIPTION_MODEL,
    transcriptionPrompt: env.VOICE_TRANSCRIPTION_PROMPT,
    turnDetection: env.VOICE_TURN_DETECTION,
    vadThreshold: env.VOICE_VAD_THRESHOLD,
    vadSilenceMs: env.VOICE_VAD_SILENCE_MS,
    vadPrefixPaddingMs: env.VOICE_VAD_PREFIX_PADDING_MS,
    noiseReduction: env.VOICE_NOISE_REDUCTION,
    micAutoGainControl: env.VOICE_MIC_AGC,
    inputGate: env.VOICE_INPUT_GATE,
    inputMode: env.VOICE_INPUT_MODE,
    transcriptWaitMs: env.VOICE_TRANSCRIPT_WAIT_MS,
    interruption: env.VOICE_INTERRUPTION,
    confirmation: env.VOICE_CONFIRMATION,
    yesNo: env.VOICE_YES_NO,
    context: env.VOICE_CONTEXT,
    agentModel: env.MASTRA_AGENT_MODEL,
    appBuild: APP_BUILD,
  };
}

/** Voice runtime config derived from the validated environment. */
export function voiceConfigFromEnv(env: AppEnv) {
  return {
    model: env.OPENAI_REALTIME_MODEL,
    ...(env.OPENAI_REALTIME_REASONING ? { reasoningEffort: env.OPENAI_REALTIME_REASONING } : {}),
    voice: env.OPENAI_REALTIME_VOICE,
    transcriptionModel: env.OPENAI_TRANSCRIPTION_MODEL,
    transcriptionPrompt: env.VOICE_TRANSCRIPTION_PROMPT,
    turnDetection: env.VOICE_TURN_DETECTION,
    vadThreshold: env.VOICE_VAD_THRESHOLD,
    vadSilenceMs: env.VOICE_VAD_SILENCE_MS,
    vadPrefixPaddingMs: env.VOICE_VAD_PREFIX_PADDING_MS,
    noiseReduction: env.VOICE_NOISE_REDUCTION,
    micAutoGainControl: env.VOICE_MIC_AGC === "on",
    inputGate: env.VOICE_INPUT_GATE,
    inputMode: env.VOICE_INPUT_MODE,
    transcriptWaitMs: env.VOICE_TRANSCRIPT_WAIT_MS,
    interruption: env.VOICE_INTERRUPTION,
  } as const;
}

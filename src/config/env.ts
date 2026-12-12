import { z } from "zod";

/**
 * Environment contract. The demo is synthetic-only: no other mode exists, and
 * no live EMR adapter exists. Values outside the allowlist abort startup
 * instead of silently degrading to a real-data path.
 */
const EnvSchema = z.object({
  APP_MODE: z.literal("synthetic").default("synthetic"),
  EMR_ADAPTER: z.literal("mock").default("mock"),
  MASTRA_BASE_URL: z.url().default("http://localhost:4111"),
  // Not used until TASK-002. Server-side only; must never reach the browser.
  OPENAI_API_KEY: z.string().min(1).optional(),
});

export type AppEnv = z.infer<typeof EnvSchema>;

export class EnvValidationError extends Error {
  constructor(public readonly issues: string[]) {
    super(`Invalid environment configuration:\n- ${issues.join("\n- ")}`);
    this.name = "EnvValidationError";
  }
}

export function loadEnv(source: Record<string, string | undefined> = process.env): AppEnv {
  // Treat empty strings as unset so a blank line in .env falls back to defaults.
  const cleaned = Object.fromEntries(
    Object.entries(source).filter(([, v]) => v !== undefined && v !== ""),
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
  };
}

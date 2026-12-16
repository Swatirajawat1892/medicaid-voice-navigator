import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { EnvValidationError } from "../config/env";

/** Settings of local observability. Separate from env.ts, so the voice runtime neither needs nor validates them. */
const Schema = z.object({
  OBSERVABILITY: z.enum(["on", "off"]).default("on"),
  /** The DuckDB file. Only one process can have it open. */
  OBSERVABILITY_DB_PATH: z.string().refine((p) => path.isAbsolute(p), "must be an absolute path").optional(),
  OBSERVABILITY_RETENTION_DAYS: z.coerce.number().int().min(1).max(30).default(7),
  OBSERVABILITY_LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
});

export interface ObservabilityConfig {
  enabled: boolean;
  databasePath: string;
  retentionDays: number;
  logLevel: "debug" | "info" | "warn" | "error";
}

const PROJECT = "medicaid-voice-navigator";
/** `mastra dev` and `mastra start` run in folders of their own below the project. */
export function projectRoot(from = process.cwd()): string {
  for (let dir = from; ; dir = path.dirname(dir)) {
    const manifest = path.join(dir, "package.json");
    try {
      if (existsSync(manifest) && (JSON.parse(readFileSync(manifest, "utf8")) as { name?: string }).name === PROJECT) return dir;
    } catch {
      // Not this one.
    }
    if (path.dirname(dir) === dir) return from;
  }
}

export function loadObservabilityConfig(source: Record<string, string | undefined> = process.env): ObservabilityConfig {
  const given = Object.fromEntries(Object.keys(Schema.shape).map((k) => [k, source[k]]).filter(([, v]) => v !== undefined && v !== ""));
  const r = Schema.safeParse(given);
  if (!r.success) throw new EnvValidationError(r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`));
  return {
    enabled: r.data.OBSERVABILITY === "on",
    // data/local is ignored by Git.
    databasePath: r.data.OBSERVABILITY_DB_PATH ?? path.join(projectRoot(), "data", "local", "observability", "telemetry.duckdb"),
    retentionDays: r.data.OBSERVABILITY_RETENTION_DAYS,
    logLevel: r.data.OBSERVABILITY_LOG_LEVEL,
  };
}

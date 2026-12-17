import type { Config } from "@mastra/core/mastra";
import { MastraStorageExporter, Observability } from "@mastra/observability";
import type { ObservabilityExporter } from "@mastra/core/observability";
import { SpanType } from "@mastra/core/observability";
import type { ObservabilityConfig } from "./config";
import { watchTransactions } from "./database-instrumentation";
import { SafeLogger } from "./logging";
import { ENVIRONMENT, SafeExporter, SERVICE } from "./sanitization";
import { loadPrices, NO_PRICES, type PriceCatalog } from "../cost/pricing";
import { openStore } from "./storage";
import { setActiveSignals, Signals } from "./tracing";
import { NO_TELEMETRY, type Telemetry } from "./types";
import { type FormNames, setFormNames } from "./vocabulary";
import { VoiceRecorder } from "./voice-instrumentation";

let current: Telemetry = NO_TELEMETRY;
/** Looks up the running instance at the time of use: the voice runtime is created before observability is ready. */
export const telemetry: Telemetry = {
  get enabled() { return current.enabled; },
  voiceSession: (info) => current.voiceSession(info),
};

export interface Started {
  /** To spread into `new Mastra(...)`. Empty when observability is off. */
  mastra: Pick<Config, "storage" | "observability" | "logger" | "environment">;
  stop(): Promise<void>;
}
const OFF: Started = { mastra: {}, stop: async () => undefined };
const PRUNE_EVERY_MS = 6 * 60 * 60_000;
const HEALTH_EVERY_MS = 60_000;

/** Says how much telemetry was lost since the last call, so gaps are never mistaken for silence. Numbers only. */
export function reportLosses(safe: SafeExporter, signals: Signals): () => void {
  let before = 0;
  return () => {
    const lost = safe.stats.dropped + safe.stats.failed + signals.problems.errors;
    if (lost === before) return;
    console.warn(`Observability: ${lost - before} events could not be recorded. The application is not affected.`);
    before = lost;
  };
}

/** Mastra's observability with one exporter behind the privacy gate. Nothing is sent anywhere else. */
export function createObservability(exporter: ObservabilityExporter, logLevel: ObservabilityConfig["logLevel"] = "info") {
  const safe = new SafeExporter(exporter);
  const observability = new Observability({
    configs: {
      local: {
        serviceName: SERVICE, exporters: [safe], logging: { enabled: true, level: logLevel },
        // One span per streamed piece of text: its content is removed anyway.
        excludeSpanTypes: [SpanType.MODEL_CHUNK],
      },
    },
  });
  const signals = new Signals(observability.getDefaultInstance()!);
  return { observability, signals, safe };
}

export function activate(signals: Signals, names: FormNames, prices?: PriceCatalog): () => void {
  setFormNames(names);
  setActiveSignals(signals);
  const unwatch = watchTransactions();
  current = {
    enabled: true,
    voiceSession: (info) => {
      try {
        return new VoiceRecorder(signals, info, prices);
      } catch {
        signals.problems.errors++;
        return NO_TELEMETRY.voiceSession(info);
      }
    },
  };
  return () => {
    unwatch();
    setActiveSignals(null);
    current = NO_TELEMETRY;
  };
}

/** Never throws: without a usable database the application starts and works without observability. */
export async function startObservability(config: ObservabilityConfig, names: FormNames): Promise<Started> {
  if (!config.enabled) return OFF;
  let prices: PriceCatalog;
  try {
    prices = loadPrices();
  } catch (e) {
    // The application starts anyway. Amounts are "unknown" rather than wrong.
    console.warn(`No cost estimates in this run. ${(e as Error).message}`);
    prices = NO_PRICES;
  }
  let store;
  try {
    store = await openStore(config.databasePath, config.retentionDays);
  } catch {
    console.warn("Observability is off for this run: its local database could not be opened. Another server of this folder may be using it. The application is not affected.");
    return OFF;
  }
  const { observability, signals, safe } = createObservability(new MastraStorageExporter({ maxBatchSize: 500, maxBatchWaitMs: 2000, byteBatching: { maxConcurrentWrites: 1 } }), config.logLevel);
  const deactivate = activate(signals, names, prices);
  const prune = () => void store.prune().catch(() => console.warn("Old observability data could not be removed. It is tried again later."));
  const first = setTimeout(prune, 60_000), timer = setInterval(prune, PRUNE_EVERY_MS);
  const losses = reportLosses(safe, signals), health = setInterval(losses, HEALTH_EVERY_MS);
  health.unref();
  first.unref();
  timer.unref();
  return {
    mastra: { storage: store.storage, observability, logger: new SafeLogger(config.logLevel), environment: ENVIRONMENT },
    stop: async () => {
      clearTimeout(first);
      clearInterval(timer);
      clearInterval(health);
      deactivate();
      await observability.shutdown().catch(() => undefined);
      await store.close().catch(() => undefined);
      losses();
    },
  };
}

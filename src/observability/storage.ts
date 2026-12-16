import { chmodSync, mkdirSync } from "node:fs";
import path from "node:path";
import { DuckDBStore } from "@mastra/duckdb";
import { InMemoryStore, MastraCompositeStore } from "@mastra/core/storage";

export interface TelemetryStore {
  /** For `new Mastra({ storage })`: only observability is written to the file. */
  storage: MastraCompositeStore;
  prune(): Promise<void>;
  close(): Promise<void>;
}

/**
 * Studio can write comments and scores straight to the database, past the
 * exporter and its privacy gate. They are free text, so they are refused.
 */
const refuse = async () => { throw new Error("Comments and scores are not stored: they could contain personal information (docs/OBSERVABILITY.md)."); };
const FREE_TEXT = { createFeedback: refuse, batchCreateFeedback: refuse, writeFeedbackReplacement: refuse, createScore: refuse, batchCreateScores: refuse };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Opens the local DuckDB file and checks that it works. It is separate from
 * the application's PostgreSQL, and nothing but telemetry is ever in it.
 * Everything else Mastra stores stays in memory, as it was before.
 */
export async function openStore(databasePath: string, retentionDays: number, attempts = 6): Promise<TelemetryStore> {
  if (databasePath !== ":memory:") mkdirSync(path.dirname(databasePath), { recursive: true, mode: 0o700 });
  const maxAge = `${retentionDays}d` as const;
  const table = { maxAge };
  for (let i = 1; ; i++) {
    const duck = new DuckDBStore({ id: "telemetry", path: databasePath, memoryLimit: "512MB", threads: 2, retention: { observability: { spans: table, metrics: table, logs: table, scores: table, feedback: table } } });
    try {
      await duck.init();
      Object.assign(duck.observability, FREE_TEXT);
      await duck.db.query("SELECT 1");
      if (databasePath !== ":memory:") chmodSync(databasePath, 0o600);
      return {
        storage: new MastraCompositeStore({ id: "mastra", default: new InMemoryStore(), domains: { observability: duck.observability } }),
        prune: async () => {
          await duck.prune({ pauseMs: 20 });
          await duck.db.execute("CHECKPOINT");
        },
        close: () => duck.close(),
      };
    } catch (e) {
      await duck.close().catch(() => undefined);
      // `mastra dev` starts the new server while the old one is still letting go of the file.
      if (i >= attempts) throw e;
      await sleep(500);
    }
  }
}

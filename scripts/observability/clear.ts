// Deletes all local telemetry of this folder. Nothing else: the application's PostgreSQL is not touched.
// Usage: npm run obs:clear -- --yes
import { existsSync, rmSync } from "node:fs";
import { DuckDBStore } from "@mastra/duckdb";
import { loadObservabilityConfig } from "../../src/observability/config";

const { databasePath } = loadObservabilityConfig();
if (!existsSync(databasePath)) console.log("There is no telemetry here.");
else if (!process.argv.includes("--yes")) console.log(`Would delete ${databasePath}. To do it: npm run obs:clear -- --yes`);
else {
  const store = new DuckDBStore({ path: databasePath });
  try {
    await store.db.query("SELECT 1"); // Fails while a server has the file open.
    await store.close();
    for (const f of [databasePath, `${databasePath}.wal`]) rmSync(f, { force: true });
    console.log("Deleted.");
  } catch {
    await store.close().catch(() => undefined);
    console.error("Not deleted: the file is in use or damaged. Stop the Mastra server of this folder first, or delete the file yourself.");
    process.exitCode = 1;
  }
}

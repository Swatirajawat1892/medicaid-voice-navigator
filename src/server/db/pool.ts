import { channel } from "node:diagnostics_channel";
import pg from "pg";
import type { DatabaseTarget } from "../../config/database";

export type Pool = pg.Pool;
export type Client = pg.PoolClient;

/** Bounded in every direction, so an unavailable or stuck database gives an error instead of a hanging page. */
export function createPool(target: DatabaseTarget, options: pg.PoolConfig = {}): Pool {
  const pool = new pg.Pool({
    connectionString: target.url,
    max: 10,
    connectionTimeoutMillis: 3_000,
    idleTimeoutMillis: 30_000,
    statement_timeout: 5_000,
    // The server enforces the limit above; this one covers a server that has stopped answering at all.
    query_timeout: 6_000,
    lock_timeout: 3_000,
    idle_in_transaction_session_timeout: 10_000,
    application_name: "medicaid-voice-navigator",
    ...options,
  });
  // An idle connection can break at any time (for example when PostgreSQL restarts). Without a
  // listener that would stop the process; the pool replaces the connection by itself.
  pool.on("error", (e) => console.error(JSON.stringify({ event: "db_idle_connection_lost", code: (e as { code?: string }).code ?? null })));
  return pool;
}

/** Durations only, for whoever listens (src/observability). Without a listener this costs nothing. */
const transactions = channel("navigator.db.transaction");

/** Commits if `work` returns, rolls back if it throws. A connection that cannot be rolled back is discarded. */
export async function transaction<T>(pool: Pool, work: (c: Client) => Promise<T>): Promise<T> {
  const asked = performance.now();
  const client = await pool.connect();
  const began = performance.now();
  let status: "committed" | "rolled_back" = "rolled_back";
  let broken: Error | undefined;
  // While checked out, the pool's own listener does not cover this connection.
  const onError = (e: Error) => { broken = e; };
  client.on("error", onError);
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    status = "committed";
    return result;
  } catch (e) {
    // A connection that stopped answering is closed, which also rolls back.
    if (e instanceof Error && e.message === "Query read timeout") broken = e;
    else await client.query("ROLLBACK").catch((r: Error) => { broken = r; });
    throw e;
  } finally {
    client.off("error", onError);
    client.release(broken);
    if (transactions.hasSubscribers) transactions.publish({ waitMs: began - asked, durationMs: performance.now() - began, status });
  }
}

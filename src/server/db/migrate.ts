import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { Pool } from "./pool";

const LOCK = 7216_003; // Any fixed number; keeps two migration runs from overlapping.

/**
 * Applies db/migrations/NNNN_name.sql in order, each in its own transaction.
 * An applied file must never change: that is an error, not a re-run.
 */
export async function migrate(pool: Pool, dir = path.join(process.cwd(), "db", "migrations")): Promise<string[]> {
  const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
  const bad = files.find((f, i) => !/^\d{4}_[a-z0-9_]+\.sql$/.test(f) || Number(f.slice(0, 4)) !== i + 1);
  if (bad) throw new Error(`Migration files must be numbered without gaps: ${bad}`);
  const client = await pool.connect();
  const applied: string[] = [];
  try {
    await client.query("SELECT pg_advisory_lock($1)", [LOCK]);
    await client.query("CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())");
    const done = new Map((await client.query<{ name: string; checksum: string }>("SELECT name, checksum FROM schema_migrations")).rows.map((r) => [r.name, r.checksum]));
    const unknown = [...done.keys()].find((n) => !files.includes(n));
    if (unknown) throw new Error(`The database has a migration this version does not know: ${unknown}`);
    for (const name of files) {
      const sql = (await readFile(path.join(dir, name), "utf8")).replaceAll("\r\n", "\n");
      const checksum = createHash("sha256").update(sql).digest("hex");
      const before = done.get(name);
      if (before === checksum) continue;
      if (before) throw new Error(`Migration ${name} was changed after it was applied. Add a new migration instead.`);
      try {
        await client.query("BEGIN");
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)", [name, checksum]);
        await client.query("COMMIT");
      } catch (e) {
        await client.query("ROLLBACK");
        throw e;
      }
      applied.push(name);
    }
    return applied;
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [LOCK]).catch(() => undefined);
    client.release();
  }
}

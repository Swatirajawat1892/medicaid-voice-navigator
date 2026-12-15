import { type DatabaseTarget, loadDatabaseTarget } from "../../src/config/database";
import { createPool, type Pool } from "../../src/server/db/pool";

/** Runs one database command against DATABASE_URL and reports failures without connection details. */
export async function run(work: (pool: Pool, target: DatabaseTarget) => Promise<void>): Promise<void> {
  let pool: Pool | undefined;
  try {
    const target = loadDatabaseTarget();
    // Migrations may take longer than a web request is allowed to.
    pool = createPool(target, { max: 2, statement_timeout: 0, query_timeout: 0, lock_timeout: 10_000 });
    await work(pool, target);
  } catch (e) {
    process.exitCode = 1;
    console.error(explain(e));
  } finally {
    await pool?.end();
  }
}

function explain(e: unknown): string {
  const code = String((e as { code?: unknown }).code ?? "");
  if (code === "ECONNREFUSED" || /timeout exceeded when trying to connect/.test((e as Error).message)) return "The database does not answer. Start it with: npm run db:up";
  if (code === "28P01") return "The database refused the password. POSTGRES_PASSWORD only takes effect when the database is first created; see docs/DATABASE_SETUP.md, Troubleshooting.";
  if (code === "3D000") return "The database named in DATABASE_URL does not exist. It must match POSTGRES_DB in .env.";
  if (code === "42P01") return "The database has no tables yet. Run: npm run db:migrate";
  return (e as Error).message;
}

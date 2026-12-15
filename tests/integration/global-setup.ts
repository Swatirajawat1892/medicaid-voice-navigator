import { loadTestDatabaseTarget } from "@/config/database";
import { migrate } from "@/server/db/migrate";
import { createPool } from "@/server/db/pool";

/** Empties the TEST database and creates the schema from the real migrations. Stops everything if it is not clearly a test database. */
export default async function setup() {
  const target = loadTestDatabaseTarget();
  const pool = createPool(target, { max: 1 });
  try {
    const { rows } = await pool.query<{ name: string }>("SELECT current_database() AS name").catch((e: { code?: string }) => {
      throw new Error(`The test database does not answer (${e.code ?? "no code"}). Start it with: npm run db:test:up`);
    });
    if (rows[0]!.name !== target.database || !rows[0]!.name.endsWith("_test")) throw new Error("Refusing to run: this is not the test database.");
    await pool.query("DROP SCHEMA public CASCADE");
    await pool.query("CREATE SCHEMA public");
    await migrate(pool);
  } finally {
    await pool.end();
  }
}

// DESTRUCTIVE: deletes every application in the development database, then recreates empty tables.
import { migrate } from "../../src/server/db/migrate";
import { run } from "./_run";

await run(async (pool, target) => {
  if (!process.argv.includes(`--delete-all-data-in=${target.database}`)) {
    throw new Error(`Nothing was deleted. This would permanently delete ALL saved applications in ${target.database}.\nIf you are sure, run:\n  npm run db:reset -- --delete-all-data-in=${target.database}`);
  }
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  console.log(`Deleted everything in ${target.database}. Recreated: ${(await migrate(pool)).join(", ")}`);
});

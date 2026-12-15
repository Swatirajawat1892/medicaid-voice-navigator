import { migrate } from "../../src/server/db/migrate";
import { run } from "./_run";

await run(async (pool, target) => {
  const applied = await migrate(pool);
  console.log(applied.length ? `Applied to ${target.database}: ${applied.join(", ")}` : `${target.database} is up to date.`);
});

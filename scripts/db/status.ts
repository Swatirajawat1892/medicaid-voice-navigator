import { run } from "./_run";

await run(async (pool, target) => {
  const done = await pool.query<{ name: string }>("SELECT name FROM schema_migrations ORDER BY name");
  const n = await pool.query<{ status: string; n: string }>("SELECT status, count(*) AS n FROM applications GROUP BY status ORDER BY status");
  console.log(`\n${target.database}: reachable. Migrations: ${done.rows.map((r) => r.name).join(", ") || "none"}`);
  console.log(`Applications: ${n.rows.map((r) => `${r.n} ${r.status}`).join(", ") || "none"}`);
});

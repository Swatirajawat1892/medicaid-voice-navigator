// SYNTHETIC: saves the invented example family and an empty application in the development database.
import { randomUUID } from "node:crypto";
import { createPostgresRepository } from "../../src/server/applications/postgres-repository";
import { createSessionService, SESSION_COOKIE } from "../../src/server/applications/sessions";
import { run } from "./_run";

await run(async (pool) => {
  const { actor, token } = await createSessionService(pool).issue();
  const repository = createPostgresRepository(pool);
  for (const start of ["example", "empty"] as const) {
    const a = await repository.create(actor, { requestId: randomUUID(), start });
    console.log(`Created ${start === "example" ? "the example family" : "an empty application"}: ${a.applicationId}`);
  }
  console.log(`
These belong to a new demo session, so a browser does not see them by itself. To open them on
http://localhost:3000/application, set this cookie in the browser's developer tools:
  name ${SESSION_COOKIE}, path /api/applications, HttpOnly, value ${token}
Anyone with this value can open them. To just get an example family in your own browser, use the
button "Start with the example family" instead.`);
});

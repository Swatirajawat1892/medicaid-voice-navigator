import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { parseDatabaseUrl } from "@/config/database";
import type { ApplicationCommand } from "@/core/application/commands";
import { getAnswer } from "@/core/form-engine";
import { createPool } from "@/server/db/pool";
import { findField, findGroup, newActor, openApplication, person, repositoryOn, testPool } from "./helpers";

/** Real PostgreSQL. SYNTHETIC data. Numbers refer to the required tests of TASK-003C. */
const pool = testPool();
afterAll(() => pool.end());

describe("persisting an application", () => {
  it("1, 15. an application is created once and restored by a completely new repository", async () => {
    const a = await openApplication(pool);
    const requestId = randomUUID();
    const [x, y] = await Promise.all([a.repository.create(a.actor, { requestId, start: "empty" }), a.repository.create(a.actor, { requestId, start: "empty" })]);
    expect(x.applicationId).toBe(y.applicationId); // a doubled request creates one application
    await a.set("parties.respondent_role", "helper");
    expect((await a.reload()).revision).toBe(2);
    expect((await a.reload()).steps[0]).toMatchObject({ kind: "answer", key: "parties.contact_is_person_1" });
    expect((await a.repository.list(a.actor)).map((s) => s.applicationId).sort()).toEqual([a.id, x.applicationId].sort());
  });

  it("2, 19. household members keep their IDs and revision; numbers are never reused", async () => {
    const a = await openApplication(pool);
    const one = await a.add("household_member", { tag: "person_1" });
    const two = await a.add("household_member", { tag: "additional" });
    const three = await a.add("household_member", { tag: "additional" });
    for (const [id, name] of [[one, "Maria"], [two, "Daniel"], [three, "Lucia"]] as const) await a.set("person.first_name", name, id);
    await a.must({ type: "remove_record", recordId: two });
    const four = await a.add("household_member", { tag: "additional" });
    expect(new Set([one, two, three, four]).size).toBe(4);
    const v = await a.reload();
    expect(v.people.map((p) => [p.recordId, p.name])).toEqual([[one, "Maria"], [three, "Lucia"], [four, null]]);
    expect(v.revision).toBe(a.revision);
    expect((await a.stored()).revision).toBe(11);
  });

  it("3. several jobs per person", async () => {
    const a = await openApplication(pool, "example");
    const v = await a.reload();
    const daniel = person(v, "Daniel");
    const job = await a.add("employment", { parentId: daniel });
    await a.set("employment.gross_pay", { amount: "512.34", basis: "gross" }, job);
    const jobs = findGroup(await a.reload(), "employment").records;
    expect(jobs.map((r) => [r.label, r.fields.find((f) => f.address.fieldId === "employment.gross_pay")!.confirmed])).toEqual([["Maria", "$850.00 gross"], ["Maria", "$300.00 gross"], ["Daniel", "$512.34 gross"]]);
  });

  it("4. a proposal is stored as pending and becomes an answer only through an explicit confirmation of that proposal", async () => {
    const a = await openApplication(pool);
    const candidate = await a.propose("parties.respondent_role", "helper");
    expect(await a.field("parties.respondent_role")).toMatchObject({ state: "pending", confirmed: null, pending: { candidateId: candidate } });
    expect(await a.confirm("parties.respondent_role", "cand_9999")).toMatchObject({ ok: false, code: "CANDIDATE_MISMATCH" });
    expect((await a.confirm("parties.respondent_role", candidate)).ok).toBe(true);
    expect(await a.field("parties.respondent_role")).toMatchObject({ state: "confirmed", confirmed: "Someone helping", pending: null });
    const stored = getAnswer(await a.stored(), { fieldId: "parties.respondent_role", recordId: null });
    expect(stored.confirmed!.provenance).toMatchObject({ source: "typed", evidenceRef: expect.stringMatching(/^command:/) });
  });

  it("5. a correction keeps the earlier value in history", async () => {
    const a = await openApplication(pool);
    await a.set("parties.respondent_role", "helper");
    await a.set("parties.respondent_role", "contact_person");
    const answer = getAnswer(await a.stored(), { fieldId: "parties.respondent_role", recordId: null });
    expect([answer.confirmed!.value, answer.history.map((h) => h.value)]).toEqual(["contact_person", ["helper"]]);
  });

  it("6. skipped and blank answers stay skipped and blank", async () => {
    const a = await openApplication(pool);
    await a.must({ type: "set_aside", address: { fieldId: "applicant.phone", recordId: null }, as: "deferred" });
    await a.must({ type: "set_aside", address: { fieldId: "applicant.suffix", recordId: null }, as: "declined" });
    expect([(await a.field("applicant.phone")).state, (await a.field("applicant.suffix")).state]).toEqual(["deferred", "declined"]);
  });

  it("7. an appendix becomes needed, also after restoring", async () => {
    const a = await openApplication(pool, "example");
    const status = async () => (await a.reload()).sections.find((s) => s.sectionId === "appendix_e")!.applicability;
    expect(await status()).toBe("not_applicable");
    await a.set("person.daily_activity_limitation", "yes", person(await a.reload(), "Lucia"));
    expect(await status()).toBe("applicable");
  });

  it("archiving hides and locks an application but keeps its data", async () => {
    const a = await openApplication(pool, "example");
    await a.repository.archive(a.actor, a.id);
    await a.repository.archive(a.actor, a.id); // harmless
    expect(await a.repository.list(a.actor)).toEqual([]);
    expect(await a.run({ type: "remove_record", recordId: "hm_0012" })).toMatchObject({ ok: false, code: "ARCHIVED" });
    expect((await pool.query("SELECT status, revision = (state->>'revision')::int AS same FROM applications WHERE id = $1", [a.id])).rows).toEqual([{ status: "archived", same: true }]);
    expect((await a.counts()).events).toBe(2);
  });
});

describe("access", () => {
  it("10. another session cannot list, open, change, preview or archive it, and learns nothing", async () => {
    const a = await openApplication(pool, "example");
    const stranger = await newActor(pool);
    const before = await a.stored();
    const command: ApplicationCommand = { type: "remove_record", recordId: person(await a.reload(), "Lucia") };
    expect(await a.repository.list(stranger)).toEqual([]);
    for (const attempt of [
      () => a.repository.load(stranger, a.id),
      () => a.repository.execute(stranger, a.id, { commandId: randomUUID(), expectedRevision: a.revision, command }),
      () => a.repository.previewRemoval(stranger, a.id, command.recordId),
      () => a.repository.archive(stranger, a.id),
      () => a.repository.load(stranger, randomUUID()), // an unknown ID looks the same
    ]) await expect(attempt()).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await a.stored()).toEqual(before);
  });
  it("an expired session has no access", async () => {
    const a = await openApplication(pool);
    await pool.query("UPDATE demo_sessions SET expires_at = now() - interval '1 second' WHERE id = $1", [a.actor.sessionId]);
    await expect(a.repository.load(a.actor, a.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await a.repository.list(a.actor)).toEqual([]);
  });
});

describe("commands are applied exactly once", () => {
  const add: ApplicationCommand = { type: "add_record", groupId: "household_member", tag: "additional" };
  it("11. the same command repeated, one after another or at the same time, adds one record", async () => {
    const a = await openApplication(pool);
    const request = { commandId: randomUUID(), expectedRevision: 0, command: add };
    const results = await Promise.all(Array.from({ length: 8 }, () => a.repository.execute(a.actor, a.id, request)));
    results.push(await a.repository.execute(a.actor, a.id, request));
    expect(results.every((r) => r.ok)).toBe(true);
    expect(results.filter((r) => r.ok && !r.replayed)).toHaveLength(1);
    expect(new Set(results.map((r) => r.ok && r.recordId))).toEqual(new Set(["hm_0001"])); // the original outcome every time
    expect((await a.reload()).people).toHaveLength(1);
    expect(await a.counts()).toEqual({ commands: 1, events: 2 });
  });
  it("11. a late repeat returns the original outcome with the current view", async () => {
    const a = await openApplication(pool);
    const request = { commandId: randomUUID(), expectedRevision: 0, command: add };
    await a.repository.execute(a.actor, a.id, request);
    await a.repository.execute(a.actor, a.id, { commandId: randomUUID(), expectedRevision: 1, command: add });
    expect(await a.repository.execute(a.actor, a.id, request)).toMatchObject({ ok: true, replayed: true, recordId: "hm_0001", view: { revision: 2 } });
  });
  it("12. a command ID cannot be reused for something else", async () => {
    const a = await openApplication(pool);
    const commandId = randomUUID();
    await a.repository.execute(a.actor, a.id, { commandId, expectedRevision: 0, command: add });
    for (const other of [{ expectedRevision: 0, command: { ...add, tag: "person_1" } }, { expectedRevision: 1, command: add }]) {
      expect(await a.repository.execute(a.actor, a.id, { commandId, ...other })).toMatchObject({ ok: false, code: "COMMAND_ID_REUSED", view: { revision: 1 } });
    }
    expect((await a.reload()).people).toHaveLength(1);
  });
  it("13. of many different commands made against the same revision, exactly one wins", async () => {
    const a = await openApplication(pool);
    const results = await Promise.all(Array.from({ length: 12 }, () => a.repository.execute(a.actor, a.id, { commandId: randomUUID(), expectedRevision: 0, command: add })));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok).every((r) => !r.ok && r.code === "STALE_REVISION" && r.view.revision === 1)).toBe(true);
    expect(await a.stored()).toMatchObject({ revision: 1, nextSeq: 2 });
    expect(await a.counts()).toEqual({ commands: 1, events: 2 });
  });
  it("a refused command changes and records nothing, and does not use up its ID", async () => {
    const a = await openApplication(pool);
    const before = [await a.stored(), await a.counts()];
    expect(await a.run({ type: "propose", address: { fieldId: "applicant.phone", recordId: null }, raw: "12" })).toMatchObject({ ok: false, code: "INVALID_FORMAT" });
    expect([await a.stored(), await a.counts()]).toEqual(before);
  });
});

describe("failures", () => {
  it.each(["application_events", "application_commands"])("14. if writing %s fails, the answer is not saved either", async (table) => {
    const a = await openApplication(pool);
    const before = [await a.stored(), await a.counts()];
    const candidate: ApplicationCommand = { type: "propose", address: { fieldId: "parties.respondent_role", recordId: null }, raw: "helper" };
    const request = { commandId: randomUUID(), expectedRevision: 0, command: candidate };
    await pool.query(`CREATE FUNCTION fail_on_purpose() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'secret detail'; END $$`);
    await pool.query(`CREATE TRIGGER fail_on_purpose BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION fail_on_purpose()`);
    try {
      const e = await a.repository.execute(a.actor, a.id, request).catch((x: Error) => x);
      expect(e).toMatchObject({ name: "RepositoryError", code: "INTERNAL", message: "INTERNAL" });
      expect([await a.stored(), await a.counts()]).toEqual(before);
    } finally {
      await pool.query("DROP FUNCTION fail_on_purpose CASCADE");
    }
    expect(await a.repository.execute(a.actor, a.id, request)).toMatchObject({ ok: true, replayed: false }); // the same request can be retried
  });
  it("the database itself refuses a revision that differs from the state", async () => {
    const a = await openApplication(pool);
    await expect(pool.query("UPDATE applications SET revision = revision + 1 WHERE id = $1", [a.id])).rejects.toMatchObject({ code: "23514", constraint: "applications_revision_matches_state" });
    await expect(pool.query("UPDATE applications SET state = state - 'revision' WHERE id = $1", [a.id])).rejects.toMatchObject({ code: "23514" });
    await expect(pool.query("UPDATE applications SET schema_version = 'other' WHERE id = $1", [a.id])).rejects.toMatchObject({ code: "23514", constraint: "applications_form_matches_state" });
  });
  it("16. an application from another schema version is refused, kept unchanged and does not hide others", async () => {
    const a = await openApplication(pool, "example");
    const other = await a.repository.create(a.actor, { requestId: randomUUID(), start: "empty" });
    await pool.query("UPDATE applications SET schema_version = '2031-01.1', state = jsonb_set(state, '{schemaVersion}', '\"2031-01.1\"') WHERE id = $1", [a.id]);
    const raw = async () => (await pool.query("SELECT state FROM applications WHERE id = $1", [a.id])).rows[0].state;
    const before = await raw();
    await expect(a.repository.load(a.actor, a.id)).rejects.toMatchObject({ code: "UNSUPPORTED_SCHEMA_VERSION" });
    await expect(a.run({ type: "add_record", groupId: "household_member", tag: "additional" })).rejects.toMatchObject({ code: "UNSUPPORTED_SCHEMA_VERSION" });
    expect((await a.repository.list(a.actor)).map((s) => [s.applicationId, s.title === null]).sort()).toEqual([[a.id, true], [other.applicationId, false]].sort());
    expect(await raw()).toEqual(before);
  });
  it("a damaged state is refused instead of being half read", async () => {
    const a = await openApplication(pool, "example");
    await pool.query(`UPDATE applications SET state = jsonb_set(state, '{answers,"person.ssn"}', '{"status":"confirmed"}') WHERE id = $1`, [a.id]);
    await expect(a.repository.load(a.actor, a.id)).rejects.toMatchObject({ code: "INVALID_STATE" });
  });
  it("17. an unreachable database gives a controlled error without connection details", async () => {
    const down = createPool(parseDatabaseUrl("X", "postgresql://someone:hunter2@localhost:5999/nothing_test"), { connectionTimeoutMillis: 500 });
    const e = await repositoryOn(down).list({ sessionId: randomUUID() }).catch((x: Error) => x);
    expect(e).toMatchObject({ code: "DATABASE_UNAVAILABLE", message: "DATABASE_UNAVAILABLE" });
    await down.end();
  });
  it("a connection lost in the middle gives an error, and the next request works", async () => {
    const a = await openApplication(pool);
    const own = testPool({ max: 1 });
    const repository = repositoryOn(own);
    const pid = (await own.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
    const blocker = await pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT 1 FROM applications WHERE id = $1 FOR UPDATE", [a.id]);
    const waiting = repository.archive(a.actor, a.id).catch((x: Error) => x);
    await new Promise((r) => setTimeout(r, 200));
    await pool.query("SELECT pg_terminate_backend($1)", [pid]);
    expect(await waiting).toMatchObject({ code: "DATABASE_UNAVAILABLE" });
    await blocker.query("ROLLBACK");
    blocker.release();
    expect((await repository.load(a.actor, a.id)).status).toBe("draft");
    await own.end();
  });
  it("a database without tables is reported as not ready", async () => {
    const empty = testPool({ max: 1, options: "-c search_path=nowhere" });
    await expect(repositoryOn(empty).list({ sessionId: randomUUID() })).rejects.toMatchObject({ code: "DATABASE_NOT_READY" });
    await empty.end();
  });
});

describe("audit trail", () => {
  it("records what changed and where, in order, and never the answers", async () => {
    const a = await openApplication(pool);
    const id = await a.add("household_member", { tag: "person_1" });
    await a.set("person.first_name", "Zebulonia", id);
    await a.set("person.date_of_birth", "07/04/1976", id);
    const { rows } = await pool.query("SELECT * FROM application_events WHERE application_id = $1 ORDER BY id", [a.id]);
    expect(rows.map((r) => [r.event_type, r.previous_revision, r.resulting_revision, r.affected_field_id, r.affected_record_id])).toEqual([
      ["application.created", null, 0, null, null], ["record.added", 0, 1, null, id],
      ["answer.proposed", 1, 2, "person.first_name", id], ["answer.confirmed", 2, 3, "person.first_name", id],
      ["answer.proposed", 3, 4, "person.date_of_birth", id], ["answer.confirmed", 4, 5, "person.date_of_birth", id],
    ]);
    const commands = (await pool.query("SELECT * FROM application_commands WHERE application_id = $1", [a.id])).rows;
    expect(JSON.stringify([rows, commands])).not.toMatch(/Zebulonia|1976/);
    expect(findField(await a.reload(), "person.first_name", id).confirmed).toBe("Zebulonia");
    expect(rows.every((r) => r.actor_reference === `session:${a.actor.sessionId}`)).toBe(true);
  });
});

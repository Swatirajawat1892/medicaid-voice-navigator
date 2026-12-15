import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { ExecutionContext } from "@/core/application/execution-context";
import type { VoiceActor } from "@/core/application/repository";
import { getAnswer } from "@/core/form-engine";
import { createApplicationApi } from "@/server/applications/http";
import { createSessionService } from "@/server/applications/sessions";
import { createVoiceAccess } from "@/server/applications/voice-access";
import { newActor, openApplication, person, testPool } from "./helpers";

/** Integration-boundary hardening before TASK-003D. Real PostgreSQL, SYNTHETIC data. */
const pool = testPool();
afterAll(() => pool.end());
const voice = createVoiceAccess(pool);
const ROLE = { fieldId: "parties.respondent_role", recordId: null };
const propose = { type: "propose", address: ROLE, raw: "helper" } as const;
const turn = (turnId = "turn_1") => ExecutionContext.voice({ turnId });

const bind = async (a: Awaited<ReturnType<typeof openApplication>>): Promise<VoiceActor> => (await voice.redeem((await voice.issueGrant(a.actor, a.id)).grant))!.actor;
const events = async (id: string) => (await pool.query("SELECT event_type, actor_reference, metadata FROM application_events WHERE application_id = $1 ORDER BY id", [id])).rows;

describe("trusted execution context", () => {
  it("decides the stored provenance and the audit entry", async () => {
    const a = await openApplication(pool);
    const v = await bind(a);
    const cases = [
      { actor: a.actor, context: ExecutionContext.typed(), source: "typed", ref: /^command:/, meta: { channel: "typed" } },
      { actor: v, context: turn("turn_7"), source: "user_statement", ref: new RegExp(`^voice:${v.voiceBindingId}/turn_7$`), meta: { channel: "voice", reference: "turn_7" } },
      { actor: a.actor, context: ExecutionContext.emr({ recordRef: "mock-42" }), source: "prefill", ref: /^emr:mock-42$/, meta: { channel: "emr", reference: "mock-42" } },
    ];
    for (const [i, c] of cases.entries()) {
      expect(await a.repository.execute(c.actor, a.id, { commandId: randomUUID(), expectedRevision: i, command: propose }, c.context)).toMatchObject({ ok: true });
      const candidate = getAnswer(await a.stored(), ROLE).candidate!;
      expect(candidate.provenance).toEqual({ source: c.source, evidenceRef: expect.stringMatching(c.ref) });
      expect((await events(a.id)).at(-1)).toMatchObject({ event_type: "answer.proposed", metadata: c.meta, actor_reference: c.actor === v ? `voice:${v.voiceBindingId}` : `session:${a.actor.sessionId}` });
    }
    // Imported data is only a suggestion.
    expect(getAnswer(await a.stored(), ROLE)).toMatchObject({ status: "prefilled", confirmed: null });
  });
  it("refuses look-alikes, a channel that does not match the actor, and spoken input without a context", async () => {
    const a = await openApplication(pool);
    const v = await bind(a);
    const forged = [{ channel: "voice", reference: "turn_1" }, JSON.parse(JSON.stringify(turn())), { ...turn() }, Object.create(ExecutionContext.prototype), null] as unknown as ExecutionContext[];
    const run = (actor: typeof a.actor | VoiceActor, context?: ExecutionContext) => a.repository.execute(actor, a.id, { commandId: randomUUID(), expectedRevision: 0, command: propose }, context);
    for (const f of forged.slice(0, 4)) for (const actor of [a.actor, v]) await expect(run(actor, f)).rejects.toMatchObject({ code: "NOT_PERMITTED" });
    await expect(run(a.actor, turn())).rejects.toMatchObject({ code: "NOT_PERMITTED" });
    await expect(run(v, ExecutionContext.typed())).rejects.toMatchObject({ code: "NOT_PERMITTED" });
    await expect(run(v)).rejects.toMatchObject({ code: "NOT_PERMITTED" });
    expect((await a.stored()).revision).toBe(0);
  });
  it("imported data can only be proposed; voice cannot remove records, create, or archive", async () => {
    const a = await openApplication(pool, "example");
    const v = await bind(a);
    const emr = ExecutionContext.emr({ recordRef: "mock-1" });
    const lucia = person(await a.reload(), "Lucia");
    const run = (actor: typeof a.actor | VoiceActor, command: unknown, context: ExecutionContext) => a.repository.execute(actor, a.id, { commandId: randomUUID(), expectedRevision: a.revision, command: command as typeof propose }, context);
    const candidateId = await a.propose("income.varies_month_to_month", "yes");
    for (const command of [{ type: "confirm", address: { fieldId: "income.varies_month_to_month", recordId: null }, candidateId }, { type: "remove_record", recordId: lucia }, { type: "add_record", groupId: "household_member", tag: "additional" }]) await expect(run(a.actor, command, emr)).rejects.toMatchObject({ code: "NOT_PERMITTED" });
    await expect(run(v, { type: "remove_record", recordId: lucia }, turn())).rejects.toMatchObject({ code: "NOT_PERMITTED" });
    await expect(a.repository.create(v, { requestId: randomUUID(), start: "empty" })).rejects.toMatchObject({ code: "NOT_PERMITTED" });
    await expect(a.repository.archive(v, a.id)).rejects.toMatchObject({ code: "NOT_PERMITTED" });
    expect((await a.stored()).revision).toBe(a.revision);
  });
  it("commands from any channel are validated by the repository itself", async () => {
    const a = await openApplication(pool);
    const v = await bind(a);
    for (const command of [{ ...propose, provenance: { source: "typed" } }, { type: "replace_state", state: {} }, { type: "clarify", address: ROLE, reason: "THE_USER_SAID_MARIA" }]) {
      await expect(a.repository.execute(v, a.id, { commandId: randomUUID(), expectedRevision: 0, command: command as never }, turn())).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    }
  });
  it("a command cannot be repeated as if it came from another channel", async () => {
    const a = await openApplication(pool);
    const v = await bind(a);
    const request = { commandId: randomUUID(), expectedRevision: 0, command: propose };
    expect(await a.repository.execute(v, a.id, request, turn("turn_1"))).toMatchObject({ ok: true, replayed: false });
    expect(await a.repository.execute(v, a.id, request, turn("turn_1"))).toMatchObject({ ok: true, replayed: true });
    expect(await a.repository.execute(v, a.id, request, turn("turn_2"))).toMatchObject({ ok: false, code: "COMMAND_ID_REUSED" });
    expect(await a.repository.execute(a.actor, a.id, request)).toMatchObject({ ok: false, code: "COMMAND_ID_REUSED" });
  });
});

describe("binding a voice session", () => {
  it("gives access to exactly one application of the browser session", async () => {
    const a = await openApplication(pool);
    const second = await a.repository.create(a.actor, { requestId: randomUUID(), start: "empty" });
    const { grant } = await voice.issueGrant(a.actor, a.id);
    const bound = (await voice.redeem(grant))!;
    expect(bound.applicationId).toBe(a.id);
    expect((await a.repository.load(bound.actor, a.id)).applicationId).toBe(a.id);
    expect((await a.repository.list(bound.actor)).map((x) => x.applicationId)).toEqual([a.id]);
    await expect(a.repository.load(bound.actor, second.applicationId)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await events(a.id)).at(-1)).toMatchObject({ event_type: "voice.bound", actor_reference: `voice:${bound.actor.voiceBindingId}` });
    expect(JSON.stringify((await pool.query("SELECT *, encode(grant_hash, 'base64') AS b FROM voice_bindings")).rows)).not.toContain(grant);
  });
  it("a grant works once, even when redeemed many times at once", async () => {
    const a = await openApplication(pool);
    const { grant } = await voice.issueGrant(a.actor, a.id);
    const results = await Promise.all(Array.from({ length: 6 }, () => voice.redeem(grant)));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await voice.redeem(grant)).toBeNull();
    for (const bad of ["", "x", "A".repeat(43), null, { $ne: 1 }]) expect(await voice.redeem(bad as string)).toBeNull();
  });
  it("a grant is only issued for an application the browser session may use", async () => {
    const a = await openApplication(pool);
    await expect(voice.issueGrant(await newActor(pool), a.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(voice.issueGrant(a.actor, randomUUID())).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(voice.issueGrant(await bind(a), a.id)).rejects.toMatchObject({ code: "NOT_PERMITTED" }); // a voice session cannot extend itself
    await a.repository.archive(a.actor, a.id);
    await expect(voice.issueGrant(a.actor, a.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
  it.each([
    ["the grant is too old", "UPDATE voice_bindings SET grant_expires_at = now() - interval '1 second' WHERE application_id = $1"],
    ["the browser session ended", "UPDATE demo_sessions SET expires_at = now() - interval '1 second' WHERE id = (SELECT session_id FROM application_access WHERE application_id = $1)"],
    ["access was taken away", "DELETE FROM application_access WHERE application_id = $1"],
    ["the application was archived", "UPDATE applications SET status = 'archived' WHERE id = $1"],
  ])("a grant cannot be redeemed after %s", async (_, sql) => {
    const a = await openApplication(pool);
    const { grant } = await voice.issueGrant(a.actor, a.id);
    await pool.query(sql, [a.id]);
    expect(await voice.redeem(grant)).toBeNull();
  });
  it.each([
    ["it expires", (id: string) => pool.query("UPDATE voice_bindings SET expires_at = now() - interval '1 second' WHERE application_id = $1", [id])],
    ["the browser session ends", (id: string) => pool.query("UPDATE demo_sessions SET expires_at = now() - interval '1 second' WHERE id = (SELECT session_id FROM application_access WHERE application_id = $1)", [id])],
    ["access is taken away", (id: string) => pool.query("DELETE FROM application_access WHERE application_id = $1", [id])],
  ])("a binding stops working as soon as %s", async (_, change) => {
    const a = await openApplication(pool);
    const v = await bind(a);
    await change(a.id);
    await expect(a.repository.load(v, a.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(a.repository.execute(v, a.id, { commandId: randomUUID(), expectedRevision: 0, command: propose }, turn())).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
  it("ending it, or starting another voice session, ends the earlier one; the browser keeps working", async () => {
    const a = await openApplication(pool);
    const first = await bind(a);
    const second = await bind(a);
    await expect(a.repository.load(first, a.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await a.repository.load(second, a.id);
    await voice.end(second);
    await voice.end(second);
    await expect(a.repository.load(second, a.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await a.run(propose)).ok).toBe(true);
  });
});

describe("creating an application", () => {
  it("the same request ID with different input is refused and creates nothing", async () => {
    const a = await openApplication(pool);
    const requestId = randomUUID();
    const first = await a.repository.create(a.actor, { requestId, start: "empty" });
    expect((await a.repository.create(a.actor, { requestId, start: "empty" })).applicationId).toBe(first.applicationId);
    await expect(a.repository.create(a.actor, { requestId, start: "example" })).rejects.toMatchObject({ code: "REQUEST_ID_REUSED" });
    expect(await a.repository.list(a.actor)).toHaveLength(2);
  });
});

describe("reconciling after an unclear failure", () => {
  it("says whether one command was applied, with the matching state", async () => {
    const a = await openApplication(pool);
    const commandId = randomUUID();
    expect(await a.repository.reconcile(a.actor, a.id, commandId)).toMatchObject({ command: { applied: false }, view: { revision: 0 } });
    await a.repository.execute(a.actor, a.id, { commandId, expectedRevision: 0, command: { type: "add_record", groupId: "household_member", tag: "person_1" } });
    expect(await a.repository.reconcile(a.actor, a.id, commandId)).toMatchObject({ command: { applied: true, recordId: "hm_0001" }, view: { revision: 1 } });
    await expect(a.repository.reconcile(await newActor(pool), a.id, commandId)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
  it("waits for a command that is still being saved", async () => {
    const a = await openApplication(pool);
    const c = await pool.connect();
    await c.query("BEGIN");
    await c.query("SELECT 1 FROM applications WHERE id = $1 FOR UPDATE", [a.id]);
    let done = false;
    const answer = a.repository.reconcile(a.actor, a.id, randomUUID()).finally(() => { done = true; });
    await new Promise((r) => setTimeout(r, 200));
    expect(done).toBe(false);
    await c.query("COMMIT");
    c.release();
    await answer;
  });
});

describe("HTTP boundary", () => {
  const ORIGIN = "http://localhost:3000";
  const api = createApplicationApi(() => ({ repository: null as never, sessions: createSessionService(pool), voice, trustedOrigins: [ORIGIN, "https://demo.example"] }));
  const post = (headers: Record<string, string>, body: unknown = {}) => new Request(`${ORIGIN}/api/applications`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  const good = { origin: ORIGIN, host: "localhost:3000" };

  it.each([
    ["another scheme", { origin: "https://localhost:3000", host: "localhost:3000" }],
    ["another port", { origin: "http://localhost:3001", host: "localhost:3001" }],
    ["a rebound domain whose Origin and Host agree", { origin: "http://evil.example:3000", host: "evil.example:3000" }],
    ["another name for this computer", { origin: "http://127.0.0.1:3000", host: "127.0.0.1:3000" }],
    ["a trusted origin sent to another host", { origin: "https://demo.example", host: "localhost:3000" }],
    ["plain http of an https origin", { origin: "http://demo.example", host: "demo.example" }],
    ["a trailing slash", { origin: `${ORIGIN}/`, host: "localhost:3000" }],
    ["no origin", { host: "localhost:3000" }],
  ])("refuses %s", async (_, headers) => {
    const r = await api.startSession(post(headers));
    expect([r.status, r.headers.get("set-cookie"), await r.json()]).toEqual([403, null, { error: { code: "CROSS_ORIGIN" } }]);
  });
  it("creates nothing without a session, and a session is kept while it is valid", async () => {
    const n = async () => Number((await pool.query("SELECT count(*) AS n FROM applications")).rows[0].n);
    const before = await n();
    const refused = await api.create(post(good, { requestId: randomUUID(), start: "empty" }));
    expect([refused.status, refused.headers.get("set-cookie"), await n()]).toEqual([401, null, before]);
    const first = await api.startSession(post(good));
    const cookie = first.headers.get("set-cookie")!.split(";")[0]!;
    const again = await api.startSession(post({ ...good, cookie }));
    expect([first.status, again.status, again.headers.get("set-cookie")]).toEqual([201, 200, null]);
  });
  it("a voice grant needs the browser session and never contains its credential", async () => {
    const a = await openApplication(pool);
    const { token, actor } = await createSessionService(pool).issue();
    await pool.query("UPDATE application_access SET session_id = $1 WHERE application_id = $2", [actor.sessionId, a.id]);
    expect((await api.voiceGrant(post(good), a.id)).status).toBe(401);
    const r = await api.voiceGrant(post({ ...good, cookie: `navigator_session=${token}` }), a.id);
    const body = await r.json();
    expect([r.status, Object.keys(body).sort(), body.expiresInSeconds]).toEqual([201, ["expiresInSeconds", "grant"], 60]);
    expect(JSON.stringify(body)).not.toContain(token);
    expect(await voice.redeem(body.grant)).toMatchObject({ applicationId: a.id });
    expect(await voice.redeem(token)).toBeNull(); // the cookie value is not a grant
  });
});

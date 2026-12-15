import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseDatabaseUrl } from "@/config/database";
import { createApplicationApi } from "@/server/applications/http";
import { createSessionService } from "@/server/applications/sessions";
import { createVoiceAccess } from "@/server/applications/voice-access";
import { createPool, type Pool } from "@/server/db/pool";
import { repositoryOn, testPool } from "./helpers";

/** The HTTP layer on top of real PostgreSQL, called with real Request objects. */
const pool = testPool();
afterAll(() => pool.end());
const HOST = "localhost:3000";
const apiOn = (p: Pool) => createApplicationApi(() => ({ repository: repositoryOn(p), sessions: createSessionService(p), voice: createVoiceAccess(p), trustedOrigins: [`http://${HOST}`, "https://demo.example"] }));
const api = apiOn(pool);
let logged: string[] = [];
beforeEach(() => { logged = []; vi.spyOn(console, "error").mockImplementation((...x) => { logged.push(x.join(" ")); }); });
afterEach(() => vi.restoreAllMocks());

const request = (o: { body?: unknown; cookie?: string; headers?: Record<string, string>; text?: string } = {}) =>
  new Request(`http://${HOST}/api/applications`, {
    method: o.body !== undefined || o.text !== undefined ? "POST" : "GET",
    headers: { host: HOST, ...(o.body !== undefined || o.text !== undefined ? { origin: `http://${HOST}`, "content-type": "application/json" } : {}), ...(o.cookie ? { cookie: o.cookie } : {}), ...o.headers },
    ...(o.body !== undefined || o.text !== undefined ? { body: o.text ?? JSON.stringify(o.body) } : {}),
  });
const read = async (r: Response) => ({ status: r.status, body: await r.json() });
const signIn = async () => {
  const set = (await api.startSession(request({ body: {} }))).headers.get("set-cookie")!;
  const cookie = set.split(";")[0]!;
  const created = await (await api.create(request({ cookie, body: { requestId: randomUUID(), start: "example" } }))).json();
  return { set, cookie, id: created.applicationId as string, revision: created.view.revision as number };
};
const command = (revision: number, c: unknown, more = {}) => ({ commandId: randomUUID(), expectedRevision: revision, command: c, ...more });
const propose = { type: "propose", address: { fieldId: "income.varies_month_to_month", recordId: null }, raw: "yes" };

describe("session", () => {
  it("is an HttpOnly, same-site cookie; only its hash is stored; IDs alone grant nothing", async () => {
    const s = await signIn();
    expect(s.set).toMatch(/^navigator_session=[A-Za-z0-9_-]{43}; Path=\/api\/applications; Max-Age=2592000; HttpOnly; SameSite=Strict$/);
    const token = s.cookie.split("=")[1]!;
    const dump = JSON.stringify((await pool.query("SELECT id, encode(token_hash, 'escape') AS h, encode(token_hash, 'base64') AS b FROM demo_sessions")).rows);
    expect(dump).not.toContain(token);
    expect(await read(await api.load(request(), s.id))).toEqual({ status: 401, body: { error: { code: "NO_SESSION" } } });
    expect((await api.load(request({ cookie: s.cookie }), s.id)).status).toBe(200);
    expect(await read(await api.load(request({ cookie: `navigator_session=${"A".repeat(43)}` }), s.id))).toMatchObject({ status: 401 });
  });
  it("is Secure on any host other than this computer, and is not replaced while valid", async () => {
    const r = await api.startSession(request({ body: {}, headers: { host: "demo.example", origin: "https://demo.example" } }));
    expect(r.headers.get("set-cookie")).toMatch(/; Secure$/);
    const s = await signIn();
    expect((await api.create(request({ cookie: s.cookie, body: { requestId: randomUUID(), start: "empty" } }))).headers.get("set-cookie")).toBeNull();
    expect((await read(await api.list(request({ cookie: s.cookie })))).body.applications).toHaveLength(2);
    expect(await read(await api.list(request()))).toEqual({ status: 200, body: { applications: [] } });
  });
  it("10. one session cannot reach another session's application through any route", async () => {
    const [a, b] = [await signIn(), await signIn()];
    const none = { status: 404, body: { error: { code: "NOT_FOUND" } } };
    expect(await read(await api.load(request({ cookie: b.cookie }), a.id))).toEqual(none);
    expect(await read(await api.execute(request({ cookie: b.cookie, body: command(a.revision, propose) }), a.id))).toEqual(none);
    expect(await read(await api.previewRemoval(request({ cookie: b.cookie, body: { recordId: "hm_0012" } }), a.id))).toEqual(none);
    expect(await read(await api.archive(request({ cookie: b.cookie, body: {} }), a.id))).toEqual(none);
    expect(await read(await api.load(request({ cookie: b.cookie }), "not-an-id' OR 1=1"))).toEqual(none);
  });
});

describe("requests", () => {
  it("commands return the canonical view; conflicts return the current one", async () => {
    const s = await signIn();
    const first = command(s.revision, propose);
    const send = (body: unknown) => api.execute(request({ cookie: s.cookie, body }), s.id).then(read);
    expect(await send(first)).toMatchObject({ status: 200, body: { ok: true, replayed: false, view: { revision: s.revision + 1 } } });
    expect(await send(first)).toMatchObject({ status: 200, body: { ok: true, replayed: true, view: { revision: s.revision + 1 } } });
    expect(await send({ ...first, command: { ...propose, raw: "no" } })).toMatchObject({ status: 409, body: { ok: false, code: "COMMAND_ID_REUSED" } });
    expect(await send(command(s.revision, propose))).toMatchObject({ status: 409, body: { ok: false, code: "STALE_REVISION", view: { revision: s.revision + 1 } } });
    expect(await send(command(s.revision + 1, { ...propose, address: { fieldId: "applicant.phone", recordId: null }, raw: "1" }))).toMatchObject({ status: 422, body: { ok: false, code: "INVALID_FORMAT" } });
  });
  it.each([
    ["another origin", { origin: "https://evil.example" }], ["another port on this computer", { origin: "http://localhost:4111" }], ["an opaque origin", { origin: "null" }],
    ["a cross-site fetch", { "sec-fetch-site": "cross-site" }], ["a same-site fetch", { "sec-fetch-site": "same-site" }],
  ])("refuses changes from %s", async (_, headers) => {
    const s = await signIn();
    const refused = { status: 403, body: { error: { code: "CROSS_ORIGIN" } } };
    expect(await read(await api.create(request({ body: { requestId: randomUUID(), start: "empty" }, headers })))).toEqual(refused);
    expect(await read(await api.execute(request({ cookie: s.cookie, body: command(s.revision, propose), headers }), s.id))).toEqual(refused);
    expect(await read(await api.archive(request({ cookie: s.cookie, body: {}, headers }), s.id))).toEqual(refused);
    expect(await read(await api.previewRemoval(request({ cookie: s.cookie, body: { recordId: "hm_0012" }, headers }), s.id))).toEqual(refused);
  });
  it("18. refuses malformed commands, supplied state, provenance, dates and unknown types", async () => {
    const s = await signIn();
    const send = (o: { body?: unknown; text?: string; headers?: Record<string, string> }) => api.execute(request({ cookie: s.cookie, ...o }), s.id).then(read);
    const bad = [
      {}, [], command(s.revision, { type: "replace_state", state: {} }), command(s.revision, propose, { state: { revision: 0 } }), command(s.revision, propose, { asOf: "1900-01-01" }),
      command(s.revision, { ...propose, provenance: { source: "external_party" } }), command(s.revision, { ...propose, address: { fieldId: "__proto__", recordId: null } }),
      command(s.revision, { ...propose, address: { fieldId: "applicant.phone", recordId: "constructor" } }), command(s.revision, { ...propose, raw: { nested: { deep: 1 } } }),
      command(s.revision, { ...propose, raw: "x".repeat(2_001) }), command(s.revision, { ...propose, raw: "nul \0" }), command(s.revision, { ...propose, raw: "half \ud800" }),
      command(-1, propose), { ...command(s.revision, propose), commandId: "1" },
    ];
    for (const body of bad) expect(await send({ body }), JSON.stringify(body).slice(0, 120)).toEqual({ status: 400, body: { error: { code: "INVALID_REQUEST" } } });
    expect(await send({ text: "{not json" })).toMatchObject({ status: 400 });
    expect(await send({ body: command(s.revision, propose), headers: { "content-type": "text/plain" } })).toMatchObject({ status: 400 });
    expect(await send({ text: JSON.stringify({ pad: "x".repeat(70_000) }) })).toMatchObject({ status: 413 });
    expect((await read(await api.load(request({ cookie: s.cookie }), s.id))).body.view.revision).toBe(s.revision);
  });
  it("18. values the form never collects are refused by the engine", async () => {
    const s = await signIn();
    const r = await read(await api.execute(request({ cookie: s.cookie, body: command(s.revision, { type: "propose", address: { fieldId: "step_6.signature", recordId: null }, raw: "Maria" }) }), s.id));
    expect(r).toMatchObject({ status: 422, body: { code: "MANUAL_ONLY" } });
  });
  it("17. a database that is down gives 503 with a code and nothing else, and logs no details", async () => {
    const down = createPool(parseDatabaseUrl("X", "postgresql://someone:hunter2@localhost:5999/nothing_test"), { connectionTimeoutMillis: 500 });
    const broken = apiOn(down);
    const s = await signIn();
    for (const r of [broken.create(request({ cookie: s.cookie, body: { requestId: randomUUID(), start: "empty" } })), broken.list(request({ cookie: s.cookie })), broken.execute(request({ cookie: s.cookie, body: command(s.revision, propose) }), s.id)]) {
      expect(await read(await r)).toEqual({ status: 503, body: { error: { code: "DATABASE_UNAVAILABLE" } } });
    }
    expect(logged).toHaveLength(3);
    expect(logged.join()).not.toMatch(/hunter2|someone|5999|SELECT|varies/);
    await down.end();
  });
});

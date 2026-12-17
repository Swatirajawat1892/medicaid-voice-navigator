import { EventEmitter } from "node:events";
import { afterAll, describe, expect, it, vi } from "vitest";
import { getAnswer } from "@/core/form-engine";
import { createExecutor } from "@/core/harness/executor";
import { InMemoryApplicationStateRepository } from "@/core/state/in-memory-repository";
import type { RealtimeCallsApi, SidebandSocket } from "@/integrations/realtime/openai-calls";
import { VoiceSessionManager } from "@/integrations/realtime/voice-session-manager";
import { createVoiceAccess } from "@/server/applications/voice-access";
import { confirmationPlan } from "@forms/ohio-medicaid/2025-11/confirmation";
import { createApplicationAccess } from "@/server/applications/voice-runtime";
import { createPool } from "@/server/db/pool";
import { parseDatabaseUrl } from "@/config/database";
import { openApplication, person, repositoryOn, testPool } from "./helpers";
import { testContext } from "../voice/talk";

/**
 * TASK-003D. The real session manager, controller, conversation, repository
 * and PostgreSQL. Only the provider connection is simulated: this test sends
 * the events OpenAI would send. SYNTHETIC data.
 */
const pool = testPool();
afterAll(() => pool.end());
const voice = createVoiceAccess(pool);
const ROLE = "parties.respondent_role";

class Socket extends EventEmitter implements SidebandSocket {
  readyState = 1;
  sent: Record<string, unknown>[] = [];
  closed = false;
  send(d: string) { this.sent.push(JSON.parse(d) as Record<string, unknown>); }
  close() { this.closed = true; this.readyState = 3; }
}

function server(o: { failCall?: boolean; pool?: typeof pool; grouped?: boolean } = {}) {
  const repo = new InMemoryApplicationStateRepository();
  const sockets: Socket[] = [];
  const hangups: string[] = [];
  const sessions: { instructions: string; tools: unknown[] }[] = [];
  const api: RealtimeCallsApi = {
    createCall: async (_sdp, session) => { if (o.failCall) throw new Error("no"); sessions.push(session as never); return { answerSdp: "v=0", callId: `call_${sessions.length}` }; },
    hangup: async (id) => { hangups.push(id); },
    openSideband: () => { const s = new Socket(); sockets.push(s); return s; },
  };
  let offset = 0;
  const reports: unknown[] = [];
  const p = o.pool ?? pool;
  const manager = new VoiceSessionManager({
    onEnded: (r) => reports.push(r),
    repo, execute: createExecutor({ repo }), api, now: () => Date.now() + offset,
    config: { model: "gpt-realtime-2.1", voice: "marin", transcriptionModel: "gpt-4o-transcribe", turnDetection: "server_vad", transcriptWaitMs: 500 },
    applications: createApplicationAccess(() => ({ repository: repositoryOn(p), voice: createVoiceAccess(p) }), { confirmation: o.grouped ? "grouped" : "immediate", context: testContext }),
  });
  return { manager, reports, sockets, hangups, sessions, later: (ms: number) => { offset += ms; } };
}
type Server = ReturnType<typeof server>;
type App = Awaited<ReturnType<typeof openApplication>>;

/** Plays the provider: the user's speech, the assistant's replies, the audio buffer. */
async function call(s: Server, a: App) {
  const { grant } = await voice.issueGrant(a.actor, a.id);
  const created = await s.manager.createForApplication({ grant });
  const session = s.manager.authorize(created.sessionId, created.sessionToken);
  await s.manager.startCall(session, "v=0\r\noffer");
  const socket = s.sockets.at(-1)!;
  const event = async (e: Record<string, unknown>) => { socket.emit("message", Buffer.from(JSON.stringify(e))); await session.controller.idle(); };
  let n = 0;
  const requests = () => socket.sent.filter((x) => x.type === "response.create") as { response?: { instructions: string; tool_choice: unknown; tools: { name: string }[] } }[];
  const waitForRequest = async (count: number) => { await vi.waitFor(() => { if (requests().length < count) throw new Error("no reply requested"); }, { timeout: 3000, interval: 5 }); return requests().at(-1)!.response!; };
  let answered = 0;
  const self = {
    created, session, socket, event, requests,
    open: async () => { socket.emit("open"); return waitForRequest(1); },
    /** The assistant's reply to the latest request. */
    replies: async (text: string | null, tool?: { name: string; args: unknown }, o: { heard?: "delivered" | "interrupted" | "playing" } = {}) => {
      answered = requests().length;
      const id = `resp_${++n}`;
      await event({ type: "response.created", response: { id } });
      const output = [...(text ? [{ type: "message", content: [{ type: "output_audio", transcript: text }] }] : []), ...(tool ? [{ type: "function_call", name: tool.name, call_id: `fc_${n}`, arguments: JSON.stringify(tool.args), status: "completed" }] : [])];
      if (text) await event({ type: "output_audio_buffer.started", response_id: id });
      await event({ type: "response.done", response: { id, status: "completed", output } });
      if (text && o.heard !== "playing") await event({ type: o.heard === "interrupted" ? "output_audio_buffer.cleared" : "output_audio_buffer.stopped", response_id: id });
    },
    says: async (text: string, p = 0.95) => {
      const item = `item_${++n}`;
      await event({ type: "input_audio_buffer.speech_started", audio_start_ms: n * 1000 });
      await event({ type: "input_audio_buffer.speech_stopped", audio_end_ms: n * 1000 + 900 });
      await event({ type: "input_audio_buffer.committed", item_id: item });
      await event({ type: "conversation.item.input_audio_transcription.completed", item_id: item, transcript: text, logprobs: [{ token: text, logprob: Math.log(p) }] });
    },
    next: () => waitForRequest(answered + 1),
    /** The exact sentence the context asks for. */
    line: (instructions: string) => /(?:exactly|Ask|meaning[^:]*): "(.+?\?)"/i.exec(instructions.split("\nNOW: ")[1]!)![1]!,
  };
  return self;
}
const ended = async (a: App) => (await pool.query("SELECT count(*)::int AS n FROM voice_bindings WHERE application_id = $1 AND redeemed_at IS NOT NULL AND ended_at IS NULL", [a.id])).rows[0].n === 0;

describe("starting", () => {
  it("binds to the application of the grant, and gives the provider no tools, answers or credentials up front", async () => {
    const a = await openApplication(pool, "example");
    const s = server();
    const c = await call(s, a);
    expect(Object.keys(c.created).sort()).toEqual(["expiresAt", "mic", "model", "sessionId", "sessionToken", "turnDetection", "voice"]);
    expect(Date.parse(c.created.expiresAt) - Date.now()).toBeGreaterThan(59 * 60_000);
    expect(s.sessions[0]!.tools).toEqual([]);
    expect(JSON.stringify(s.sessions[0])).not.toMatch(/Maria|Daniel|navigator_session/);
    const first = await c.open();
    expect(first.instructions).toMatch(/Welcome back|welcome back/);
    const snap = await s.manager.snapshot(c.session);
    expect(snap).toMatchObject({ session: { applicationId: a.id }, application: null, conversation: { revision: a.revision } });
    expect(JSON.stringify(snap)).not.toMatch(/Maria|Sample Bakery/);
  });
  it("every unusable grant gets the same answer", async () => {
    const a = await openApplication(pool);
    const s = server();
    const { grant } = await voice.issueGrant(a.actor, a.id);
    await s.manager.createForApplication({ grant });
    const old = await voice.issueGrant(a.actor, a.id);
    await pool.query("UPDATE voice_bindings SET grant_expires_at = now() - interval '1 second' WHERE application_id = $1 AND redeemed_at IS NULL", [a.id]);
    for (const body of [{ grant }, { grant: old.grant }, { grant: "A".repeat(43) }, {}, null, { grant: old.grant, applicationId: a.id }]) await expect(s.manager.createForApplication(body), JSON.stringify(body)).rejects.toMatchObject({ code: "VOICE_ACCESS_DENIED", httpStatus: 403 });
  });
  it("a failed connection, a browser that never connects and a full server give the permission back", async () => {
    const a = await openApplication(pool);
    const s = server({ failCall: true });
    const c = await s.manager.createForApplication({ grant: (await voice.issueGrant(a.actor, a.id)).grant });
    await expect(s.manager.startCall(s.manager.authorize(c.sessionId, c.sessionToken), "v=0")).rejects.toMatchObject({ code: "UPSTREAM_CALL_FAILED" });
    expect(await ended(a)).toBe(true);
    const b = await openApplication(pool);
    const idle = server();
    await idle.manager.createForApplication({ grant: (await voice.issueGrant(b.actor, b.id)).grant });
    idle.later(91_000);
    await idle.manager.sweep();
    expect(await ended(b)).toBe(true);
    const full = server();
    for (let i = 0; i < 3; i++) await full.manager.create();
    const d = await openApplication(pool);
    await expect(full.manager.createForApplication({ grant: (await voice.issueGrant(d.actor, d.id)).grant })).rejects.toMatchObject({ code: "TOO_MANY_SESSIONS" });
    expect(await ended(d)).toBe(true);
  });
  it("an unreachable database is reported as that, not as a bad grant", async () => {
    const down = createPool(parseDatabaseUrl("X", "postgresql://u:p@localhost:5999/nothing_test"), { connectionTimeoutMillis: 300 });
    await expect(server({ pool: down }).manager.createForApplication({ grant: "A".repeat(43) })).rejects.toMatchObject({ code: "APPLICATIONS_UNAVAILABLE", httpStatus: 503 });
    await down.end();
  });
});

describe("a conversation, saved in PostgreSQL", () => {
  it("answer, read-back, yes: confirmed once, with spoken provenance and the voice actor in the audit trail", async () => {
    const a = await openApplication(pool);
    const c = await call(server(), a);
    const hello = await c.open();
    await c.replies(c.line(hello.instructions));
    await c.says("I'm the contact person.");
    expect((await c.next()).tool_choice).toEqual({ type: "function", name: "propose_answer" });
    await c.replies(null, { name: "propose_answer", args: { value: "contact_person" } });
    const readBack = await c.next();
    expect(readBack.tool_choice).toBe("none");
    await c.replies(c.line(readBack.instructions));
    expect(getAnswer(await a.stored(), { fieldId: ROLE, recordId: null }).confirmed).toBeNull();
    await c.says("Yes, that's correct.");
    const after = await c.next();
    expect(after.instructions).toMatch(/CONFIRMED and saved/);
    expect(getAnswer(await a.stored(), { fieldId: ROLE, recordId: null }).confirmed).toMatchObject({ value: "contact_person", provenance: { source: "user_statement", evidenceRef: expect.stringMatching(/^voice:[0-9a-f-]{36}\/turn_1$/) } });
    const { rows } = await pool.query("SELECT event_type, actor_reference, metadata FROM application_events WHERE application_id = $1 AND command_id IS NOT NULL ORDER BY id", [a.id]);
    expect(rows.map((r) => [r.event_type, r.metadata.channel, r.metadata.reference])).toEqual([["answer.proposed", "voice", "turn_1"], ["answer.confirmed", "voice", "turn_2"]]);
    expect(rows.every((r) => r.actor_reference.startsWith("voice:"))).toBe(true);
    expect(JSON.stringify(c.session.controller.timeline)).not.toMatch(/contact person/i);
  });
  it("an interrupted read-back is not confirmed by the next yes", async () => {
    const a = await openApplication(pool);
    const c = await call(server(), a);
    await c.replies(c.line((await c.open()).instructions));
    await c.says("I'm the contact person.");
    await c.next();
    await c.replies(null, { name: "propose_answer", args: { value: "contact_person" } });
    await c.replies(c.line((await c.next()).instructions), undefined, { heard: "interrupted" });
    await c.says("Yes.");
    expect((await c.next()).instructions).toMatch(/Say exactly/);
    expect(getAnswer(await a.stored(), { fieldId: ROLE, recordId: null }).confirmed).toBeNull();
  });
  it("rejected background speech changes nothing and gets no reply", async () => {
    const a = await openApplication(pool);
    const c = await call(server(), a);
    await c.replies(c.line((await c.open()).instructions));
    const before = c.requests().length;
    await c.says("ba ba ba");
    await c.says("Yes.", 0.005);
    expect(c.requests()).toHaveLength(before);
    expect((await a.stored()).revision).toBe(0);
  });
  it("end, then a new call: the saved application goes on, and the pending value is read again first", async () => {
    const a = await openApplication(pool);
    const s = server();
    const c = await call(s, a);
    await c.replies(c.line((await c.open()).instructions));
    await c.says("I'm the contact person.");
    await c.next();
    await c.replies(null, { name: "propose_answer", args: { value: "contact_person" } });
    await c.replies(c.line((await c.next()).instructions));
    await s.manager.end(c.session, "client_end");
    expect(await ended(a)).toBe(true);
    expect((await a.reload()).steps[0]).toMatchObject({ kind: "confirm", key: ROLE });

    const d = await call(server(), a); // also a different server process
    const hello = await d.open();
    expect(hello.instructions).toMatch(/welcome back/);
    await d.replies("Welcome back."); // leaves out the value: one repeat is requested without waiting for the user
    expect(d.requests()).toHaveLength(2);
    const repeat = await d.next();
    expect(repeat.instructions).toMatch(/Say exactly/);
    await d.says("Yes, that's correct."); // said before the repeat is heard: the old read-back does not count
    expect(getAnswer(await a.stored(), { fieldId: ROLE, recordId: null }).confirmed).toBeNull();
    await d.replies(d.line(repeat.instructions));
    expect(getAnswer(await a.stored(), { fieldId: ROLE, recordId: null }).confirmed).toBeNull(); // nor does that yes count afterwards
    await d.replies(d.line((await d.next()).instructions));
    await d.says("Yes, that's correct.");
    await d.next();
    expect(getAnswer(await a.stored(), { fieldId: ROLE, recordId: null }).confirmed?.value).toBe("contact_person");
  });
});

describe("the next question, with everything saved in PostgreSQL", () => {
  const NAME = { fieldId: "applicant.first_name", recordId: null };
  const MIDDLE = { fieldId: "applicant.middle_name", recordId: null };
  const said = (i: string) => /exactly: "([^"]+)"/.exec(i.split("\nNOW: ")[1]!)![1]!;
  async function emily() {
    const a = await openApplication(pool);
    const s = server();
    const c = await call(s, a);
    await c.replies(said((await c.open()).instructions));
    const answer = async (text: string, value: string | null) => {
      await c.says(text);
      if (value !== null) { await c.next(); await c.replies(null, { name: "propose_answer", args: { value } }); }
      await c.replies(said((await c.next()).instructions));
      await c.says("Yes, that's correct.");
    };
    await answer("I'm helping someone.", "helper");
    for (let i = 0; i < 2; i++) { await c.replies(said((await c.next()).instructions)); await answer("No.", null); }
    await c.replies(said((await c.next()).instructions));
    await answer("Emily.", "Emily");
    return { a, s, c };
  }
  it("the owner's call: after Emily the next question comes; filler is followed by it; asking for it skips nothing", async () => {
    const { a, c } = await emily();
    expect(said((await c.next()).instructions)).toContain("What is Emily's middle name, if any?");
    expect(getAnswer(await a.stored(), NAME).confirmed?.value).toBe("Emily");
    await c.replies("Got it, thanks for confirming. Let me think about the next step with Emily's info.");
    expect(said((await c.next()).instructions)).toBe("What is Emily's middle name, if any?");
    await c.replies("I'm ready for the next question whenever it appears on your screen.");
    await c.says("What's the next question?");
    expect(said((await c.next()).instructions)).toBe("Sure. What is Emily's middle name, if any?");
    const stored = await a.stored();
    expect([stored.revision, getAnswer(stored, MIDDLE).status]).toEqual([8, "unanswered"]);
  });
  it("the call ends while the question is cut off: everything saved stays, and the next call asks that question", async () => {
    const { a, s, c } = await emily();
    await c.replies(said((await c.next()).instructions), undefined, { heard: "interrupted" });
    await s.manager.end(c.session, "client_end");
    const d = await call(server(), a);
    expect(said((await d.open()).instructions)).toBe("What is Emily's middle name, if any?");
    expect((await a.stored()).revision).toBe(8);
  });
  it("the button repeats the question and changes nothing; the report of an ended call has no words in it", async () => {
    const { a, s, c } = await emily();
    await c.replies("Okay.");
    await c.next();
    await c.replies("Okay.");
    expect((await s.manager.snapshot(c.session)).conversation?.delivery).toBe("failed");
    s.manager.repeatQuestion(c.session);
    expect(said((await c.next()).instructions)).toBe("What is Emily's middle name, if any?");
    expect((await a.stored()).revision).toBe(8);
    await s.manager.end(c.session, "client_end");
    expect(s.reports).toHaveLength(1);
    expect(s.reports[0]).toMatchObject({ savedApplication: true, endReason: "client_end" });
    expect(JSON.stringify(s.reports)).not.toMatch(/Emily|helping|correct\./i);
  });
});

describe("several answers and several parts, saved in PostgreSQL", () => {
  const said = (i: string) => /exactly: "([^"]+)"/.exec(i.split("\nNOW: ")[1]!)![1]!;
  it("a misheard reply, then a yes, confirms a group; an address is asked part by part; the report names parts and attempts, never values", async () => {
    expect(confirmationPlan.batches.length).toBeGreaterThan(0);
    const a = await openApplication(pool);
    const s = server({ grouped: true });
    const c = await call(s, a);
    await c.replies(said((await c.open()).instructions));
    const answer = async (text: string, value?: unknown) => { await c.says(text); await c.next(); if (value !== undefined) { await c.replies(null, { name: "propose_answer", args: { value } }); await c.next(); } };
    const heard = async () => c.replies(said((await c.next()).instructions));
    const yes = async () => { await heard(); await answer("Yes."); };
    await answer("I'm helping someone.", "helper"); await yes();
    await heard(); await answer("No."); await yes();
    await heard(); await answer("No."); await yes();
    await heard(); await answer("Emily.", "Emily");
    await heard(); await answer("She doesn't have one.");
    await heard(); await answer("Example.", "Example");
    const both = await c.next();
    expect(said(both.instructions)).toContain("first name Emily, spelled E-M-I-L-Y; and last name Example, spelled E-X-A-M-P-L-E");
    await heard(); await answer("Is that is right?");
    let v = await a.stored();
    expect(getAnswer(v, { fieldId: "applicant.last_name", recordId: null }).confirmed).toBeNull();
    await yes();
    v = await a.stored();
    expect(["applicant.first_name", "applicant.last_name"].map((f) => getAnswer(v, { fieldId: f, recordId: null }).confirmed?.value)).toEqual(["Emily", "Example"]);
    await heard(); await answer("No."); // suffix
    await heard(); await answer("No."); await yes(); // homeless
    await heard(); await answer("100 Sample Street, Columbus, Ohio, 4304.", { line1: "100 Sample Street", city: "Columbus", state: "OH", zip: "43004" });
    expect(said((await c.next()).instructions)).toContain("I heard only four digits for the ZIP code.");
    await heard(); await answer("4 3 0 0 4.");
    await yes();
    v = await a.stored();
    expect(getAnswer(v, { fieldId: "applicant.home_address", recordId: null }).confirmed?.value).toMatchObject({ line1: "100 Sample Street", zip: "43004" });
    await s.manager.end(c.session, "client_end");
    const report = JSON.stringify(s.reports);
    for (const x of ['"attempt":', '"candidates":"cand_', '"retry":1', '"readBack":"delivered"', '"origin":"voice"', "zip:missing"]) expect(report, x).toContain(x);
    expect(report).not.toMatch(/Emily|Example|Sample|43004|Columbus|helping/);
  });
});

describe("manual changes during a call", () => {
  it("the page says it saved something: speech stops, the context is new, and the old yes is worthless", async () => {
    const a = await openApplication(pool);
    const s = server();
    const c = await call(s, a);
    await c.replies(c.line((await c.open()).instructions));
    await c.says("I'm helping someone.");
    await c.next();
    await c.replies(null, { name: "propose_answer", args: { value: "helper" } });
    await c.replies(c.line((await c.next()).instructions), undefined, { heard: "playing" });
    // The same application, edited on screen.
    const now = await a.repository.load(a.actor, a.id);
    const edit = async (command: object, revision: number) => { const r = await a.repository.execute(a.actor, a.id, { commandId: crypto.randomUUID(), expectedRevision: revision, command: command as never }); if (!r.ok) throw new Error(r.code); return r; };
    const p = await edit({ type: "propose", address: ROLE && { fieldId: ROLE, recordId: null }, raw: "contact_person" }, now.view.revision);
    await edit({ type: "confirm", address: { fieldId: ROLE, recordId: null }, candidateId: p.candidateId }, p.view.revision);
    s.manager.applicationChanged(c.session);
    // Not before the database was read: a notice alone does not stop the assistant.
    await vi.waitFor(() => expect(c.socket.sent).toContainEqual({ type: "output_audio_buffer.clear" }));
    const fresh = await c.next();
    expect(fresh.instructions).toMatch(/changed on screen/);
    expect(fresh.instructions).not.toMatch(/Someone helping\. Is that right/);
    await c.event({ type: "output_audio_buffer.cleared", response_id: "resp_x" });
    await c.says("Yes, that's correct.");
    await vi.waitFor(async () => expect((await a.stored()).revision).toBe(p.view.revision + 1));
    expect(getAnswer(await a.stored(), { fieldId: ROLE, recordId: null }).confirmed).toMatchObject({ value: "contact_person", provenance: { source: "typed" } });
  });
});

describe("only one voice session", () => {
  it("a new one stops the old one's audio and tools, in the same server", async () => {
    const a = await openApplication(pool);
    const s = server();
    const first = await call(s, a);
    await first.open();
    const second = await call(s, a);
    expect(first.session).toMatchObject({ status: "ended", endReason: "replaced" });
    expect([first.socket.closed, s.hangups]).toEqual([true, ["call_1"]]);
    expect((await second.open()).instructions).toBeTruthy();
  });
  it("in another server process: the old one is refused at its next step, changes nothing and ends", async () => {
    const a = await openApplication(pool);
    const old = await call(server(), a);
    await old.replies(old.line((await old.open()).instructions));
    await call(server(), a);
    await old.says("I'm the contact person.");
    await vi.waitFor(() => expect(old.session.status).toBe("ended"));
    expect(old.session.endReason).toBe("access_ended");
    expect((await a.stored()).revision).toBe(0);
  });
});

describe("several people and jobs", () => {
  it("a second job for the same person is its own record; nothing of the first changes", async () => {
    const a = await openApplication(pool, "example");
    const v = await a.reload();
    const maria = person(v, "Maria");
    // Leave everything before the job list for later.
    for (let i = 0; i < 80; i++) {
      const step = (await a.repository.load(a.actor, a.id)).view.steps[0]!;
      if ("groupId" in step && step.groupId === "employment") break;
      await a.must("key" in step ? { type: "set_aside", address: { fieldId: step.key.split("/").at(-1)!, recordId: step.key.includes("/") ? step.key.split("/")[0]! : null }, as: "deferred" } : { type: "set_collection", groupId: step.groupId, status: "deferred" });
    }
    const c = await call(server(), a);
    await c.replies(c.line((await c.open()).instructions));
    await c.says("Yes, I have another job.");
    expect((await c.next()).tool_choice).toEqual({ type: "function", name: "add_record" });
    await c.replies(null, { name: "add_record", args: { list: "employment", person: "Maria" } });
    const ask = await c.next();
    expect(ask.instructions).toMatch(/What is the name of your employer/);
    await c.replies("What is the name of your employer?");
    await c.says("Test Florist.");
    await c.next();
    await c.replies(null, { name: "propose_answer", args: { value: "Test Florist" } });
    const jobs = (await a.reload()).sections.flatMap((x) => x.groups).find((g) => g.groupId === "employment")!.records;
    expect(jobs.map((j) => [j.parentId, j.fields[0]!.confirmed, j.fields[0]!.pending?.display ?? null])).toEqual([[maria, "Sample Bakery", null], [maria, "Example Library", null], [maria, null, "Test Florist"]]);
  });
});

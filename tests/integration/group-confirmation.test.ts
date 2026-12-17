import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { getAnswer } from "@/core/form-engine";
import { AccessEndedError, ApplicationConversation, type ApplicationPort, type ConversationEvent, type Reply } from "@/core/voice/conversation";
import { observeRepository } from "@/observability/database-instrumentation";
import { inScope } from "@/observability/tracing";
import { LogLimiter } from "@/observability/logging";
import { createVoiceAccess } from "@/server/applications/voice-access";
import { commandIdFor, createVoicePort } from "@/server/applications/voice-port";
import { ohioMedicaidRegistry as reg } from "@forms/ohio-medicaid/2025-11";
import { confirmationPlan } from "@forms/ohio-medicaid/2025-11/confirmation";
import { spokenChoices } from "@forms/ohio-medicaid/2025-11/voice";
import { observe, settle } from "../observability/helpers";
import { turn } from "../voice/fixtures";
import { openApplication, repositoryOn, testPool } from "./helpers";
import { testContext } from "../voice/talk";

/** TASK-INT-001. Answers confirmed together, with the real repository, authorization and locks. SYNTHETIC data. */
const pool = testPool();
afterAll(() => pool.end());
const voice = createVoiceAccess(pool);
const FIRST = "applicant.first_name", LAST = "applicant.last_name";
let o: ReturnType<typeof observe>;
beforeEach(() => { o = observe(); });
afterEach(() => o.stop());

/** Both names are pending and were read back; the user is about to say yes. `before(n)`: right before the nth confirm. */
async function readBack() {
  const a = await openApplication(pool);
  for (const s of ["parties.respondent_role", "parties.contact_is_person_1", "parties.wants_authorized_representative", "applicant.middle_name"]) await a.must({ type: "set_aside", address: { fieldId: s, recordId: null }, as: "deferred" });
  await a.propose(FIRST, "Emily");
  await a.propose(LAST, "Sample");
  const { grant } = await voice.issueGrant(a.actor, a.id);
  const { actor } = (await voice.redeem(grant))!;
  const real = createVoicePort(observeRepository(repositoryOn(pool)), actor, a.id);
  const hooks = { before: new Map<number, () => Promise<unknown>>(), after: new Map<number, () => void>() };
  let n = 0;
  const port: ApplicationPort = { ...real, execute: async (c, x) => {
    if (c.type !== "confirm") return real.execute(c, x);
    const k = ++n;
    await hooks.before.get(k)?.();
    const r = await real.execute(c, x);
    hooks.after.get(k)?.(); // throws: saved, but the answer is lost
    return r;
  } };
  const events: ConversationEvent[] = [];
  const c = await ApplicationConversation.open({ registry: reg, port, phrases: spokenChoices, context: testContext, plan: confirmationPlan, record: (e) => events.push(e), commandId: (x) => commandIdFor(actor.voiceBindingId, x) });
  let reply: Reply = await c.greeting();
  let id = 0, seq = 0;
  const turns: ReturnType<typeof turn>[] = [];
  const now = () => reply.instructions.split("\nNOW: ")[1]!;
  const hears = () => { const r = `r${++id}`; c.onReplyStarted(r, seq); c.onReplyText(r, /"([^"]+)"/.exec(now())![1]!, true); c.onPlayback(r, "delivered", seq); };
  const says = async (text: string) => { turns.push(turn(text, ++seq)); reply = await c.respond(turns); };
  hears();
  expect(now()).toContain("first name Emily");
  expect(now()).toContain("last name Sample");
  const confirmed = async () => { const s = await a.stored(); return [FIRST, LAST].map((f) => getAnswer(s, { fieldId: f, recordId: null }).confirmed?.value ?? null); };
  /** Somebody at the screen, on another connection. */
  const onScreen = async (command: Parameters<typeof a.must>[0]) => { const { view } = await a.repository.load(a.actor, a.id); const r = await a.repository.execute(a.actor, a.id, { commandId: randomUUID(), expectedRevision: view.revision, command }); if (!r.ok) throw new Error(r.code); };
  const group = () => events.filter((e) => e.kind === "group").map((e) => [e.status, e.code ?? null, e.saved]);
  return { a, c, hooks, hears, says, now, confirmed, onScreen, group, get reply() { return reply; }, confirms: () => n, actor };
}

describe("two names, one yes", () => {
  it("both are confirmed, each by its own command, and the same turn again changes nothing", async () => {
    const x = await readBack();
    const before = await x.a.counts();
    await x.says("Yes.");
    expect(await x.confirmed()).toEqual(["Emily", "Sample"]);
    expect((await x.a.counts()).commands).toBe(before.commands + 2);
    const { revision } = await x.a.stored();
    await x.says("Yes.");
    expect([(await x.a.stored()).revision, x.group()]).toEqual([revision, [["complete", null, 2]]]);
  });
  it("an edit on another connection between the two commands: the second is refused and read again", async () => {
    const x = await readBack();
    x.hooks.before.set(2, () => x.onScreen({ type: "propose", address: { fieldId: LAST, recordId: null }, raw: "Example" }));
    await x.says("Yes.");
    expect(await x.confirmed()).toEqual(["Emily", null]);
    expect(x.group()).toEqual([["partial", "STALE_REVISION", 1]]);
    expect(x.now()).toContain("Example");
    x.hears();
    await x.says("Yes.");
    expect(await x.confirmed()).toEqual(["Emily", "Example"]);
  });
  it("saved, but the answer was lost: found out, not repeated", async () => {
    const x = await readBack();
    x.hooks.after.set(1, () => { throw new Error("connection lost"); });
    const before = await x.a.counts();
    await x.says("Yes.");
    expect(await x.confirmed()).toEqual(["Emily", "Sample"]);
    expect([(await x.a.counts()).commands, x.confirms()]).toEqual([before.commands + 2, 2]);
  });
  it("the answer was lost and somebody changed another question meanwhile: the second is not confirmed at a state the user never heard", async () => {
    const x = await readBack();
    x.hooks.after.set(1, () => { throw new Error("connection lost"); });
    // The edit commits before the server asks what happened: the hook runs after the command and before reconcile.
    const port = (x.c as unknown as { deps: { port: ApplicationPort } }).deps.port;
    const ask = port.reconcile;
    port.reconcile = async (id) => { await x.onScreen({ type: "set_aside", address: { fieldId: "applicant.suffix", recordId: null }, as: "deferred" }); return ask(id); };
    await x.says("Yes.");
    expect(await x.confirmed()).toEqual(["Emily", null]);
    expect(x.group()).toEqual([["partial", "APPLICATION_CHANGED", 1]]);
  });
  it("another voice session takes over in between: the old one may not save the second", async () => {
    const x = await readBack();
    x.hooks.before.set(2, async () => { const { grant } = await voice.issueGrant(x.a.actor, x.a.id); await voice.redeem(grant); });
    await expect(x.says("Yes.")).rejects.toBeInstanceOf(AccessEndedError);
    expect(await x.confirmed()).toEqual(["Emily", null]);
    expect(x.group()).toEqual([["partial", "ACCESS_ENDED", 1]]);
  });
  it("what happened to each command can be followed, without a name in it", async () => {
    const x = await readBack();
    const at = o.signals.root("voice.session", {});
    x.hooks.before.set(2, () => x.onScreen({ type: "propose", address: { fieldId: LAST, recordId: null }, raw: "Example" }));
    await inScope({ signals: o.signals, at, channel: "voice", limiter: new LogLimiter(), memory: { planned: null } }, () => x.says("Yes."));
    at.end();
    await settle();
    const commands = o.collector.named("application.command").map((s) => [s.metadata.command, s.metadata.status, s.metadata.code ?? null]);
    expect(commands).toEqual([["confirm", "applied", null], ["confirm", "refused", "STALE_REVISION"]]);
    expect(o.collector.everything).not.toMatch(/Emily|Sample|Example/);
  });
});

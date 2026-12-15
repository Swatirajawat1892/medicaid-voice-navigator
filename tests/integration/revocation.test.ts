import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { ExecutionContext } from "@/core/application/execution-context";
import type { VoiceActor } from "@/core/application/repository";
import { createVoiceAccess } from "@/server/applications/voice-access";
import { openApplication, testPool } from "./helpers";

/**
 * TASK-003D D1.1. Races between a voice command that waits for the application
 * lock and the end of its permission. Real PostgreSQL, real waiting: another
 * connection holds the row lock, and pg_stat_activity shows who is queued.
 */
const pool = testPool();
afterAll(() => pool.end());
const voice = createVoiceAccess(pool);
const propose = { type: "propose", address: { fieldId: "parties.respondent_role", recordId: null }, raw: "helper" } as const;

type App = Awaited<ReturnType<typeof openApplication>>;
const bind = async (a: App): Promise<VoiceActor> => (await voice.redeem((await voice.issueGrant(a.actor, a.id)).grant))!.actor;
const speak = (a: App, v: VoiceActor, expectedRevision = 0) =>
  a.repository.execute(v, a.id, { commandId: randomUUID(), expectedRevision, command: propose }, ExecutionContext.voice({ turnId: "turn_1" })).then((r) => (r.ok ? "committed" : r.code), (e: { code: string }) => e.code);

/** Holds the application row until `release`. */
async function holdLock(a: App) {
  const c = await pool.connect();
  await c.query("BEGIN");
  await c.query("SELECT 1 FROM applications WHERE id = $1 FOR UPDATE", [a.id]);
  return { client: c, release: async () => { await c.query("COMMIT"); c.release(); } };
}
/** Waits until `n` other connections are queued for a lock. */
async function queued(n: number) {
  for (let i = 0; i < 200; i++) {
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'");
    if (rows[0].n >= n) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`expected ${n} waiting connections`);
}

describe("voice permission that ends while a command is waiting", () => {
  it("a new voice session replaces the old one: the old command is refused", async () => {
    const a = await openApplication(pool);
    const old = await bind(a);
    const { grant } = await voice.issueGrant(a.actor, a.id);
    const lock = await holdLock(a);
    // Queue order: the new session's redemption first, then the old command.
    const redeemed = voice.redeem(grant);
    await queued(1);
    const command = speak(a, old);
    await queued(2);
    await lock.release();
    expect(await redeemed).not.toBeNull();
    expect(await command).toBe("NOT_FOUND");
    expect((await a.stored()).revision).toBe(0);
    expect(await speak(a, (await redeemed)!.actor)).toBe("committed");
  });

  it("the voice session is ended: the waiting command is refused", async () => {
    const a = await openApplication(pool);
    const v = await bind(a);
    const lock = await holdLock(a);
    const command = speak(a, v);
    await queued(1);
    // Whoever holds the lock ends the binding, as `end` does.
    await lock.client.query("UPDATE voice_bindings SET ended_at = now() WHERE id = $1", [v.voiceBindingId]);
    await lock.release();
    expect(await command).toBe("NOT_FOUND");
    expect((await a.stored()).revision).toBe(0);
  });

  it.each([
    ["the binding", (v: VoiceActor) => ["UPDATE voice_bindings SET expires_at = clock_timestamp() + interval '300 milliseconds' WHERE id = $1", v.voiceBindingId]],
    ["the browser session", (v: VoiceActor) => ["UPDATE demo_sessions SET expires_at = clock_timestamp() + interval '300 milliseconds' WHERE id = $1", v.sessionId]],
  ])("%s expires while the command waits: refused", async (_, sql) => {
    const a = await openApplication(pool);
    const v = await bind(a);
    const lock = await holdLock(a);
    const [text, id] = sql(v) as [string, string];
    await pool.query(text, [id]);
    const command = speak(a, v); // still valid when it starts
    await queued(1);
    await new Promise((r) => setTimeout(r, 500));
    await lock.release();
    expect(await command).toBe("NOT_FOUND");
    expect((await a.stored()).revision).toBe(0);
  });

  it("access is taken away while the command waits: refused", async () => {
    const a = await openApplication(pool);
    const v = await bind(a);
    const lock = await holdLock(a);
    const command = speak(a, v);
    await queued(1);
    await pool.query("DELETE FROM application_access WHERE application_id = $1", [a.id]);
    await lock.release();
    expect(await command).toBe("NOT_FOUND");
  });
});

describe("ending a voice session", () => {
  it("waits for a command that is already being applied; nothing is applied after it returns", async () => {
    const a = await openApplication(pool);
    const v = await bind(a);
    // A command that has passed every check and is about to commit: it holds the application lock.
    const inFlight = await holdLock(a);
    let ended = false;
    const end = voice.end(v).then(() => { ended = true; });
    await queued(1);
    await new Promise((r) => setTimeout(r, 100));
    expect(ended).toBe(false);
    await inFlight.release();
    await end;
    expect(await speak(a, v)).toBe("NOT_FOUND");
  });

  it("many commands racing with the end: the ones that commit all come before it", async () => {
    for (let round = 0; round < 8; round++) {
      const a = await openApplication(pool);
      const v = await bind(a);
      const run = async () => {
        const done: string[] = [];
        for (let i = 0; i < 12; i++) done.push(await speak(a, v, (await a.stored()).revision));
        return done;
      };
      const talking = run();
      await new Promise((r) => setTimeout(r, round * 4));
      await voice.end(v);
      const atEnd = (await a.stored()).revision;
      await talking;
      expect((await a.stored()).revision).toBe(atEnd);
    }
  });
});

describe("starting voice sessions at the same time", () => {
  it("several grants for one application: every redemption works, one binding stays active, no deadlock", async () => {
    const a = await openApplication(pool);
    const grants = await Promise.all(Array.from({ length: 6 }, () => voice.issueGrant(a.actor, a.id)));
    const actors = (await Promise.all(grants.map((g) => voice.redeem(g.grant)))).map((r) => r!.actor);
    expect(actors).toHaveLength(6);
    const results = await Promise.all(actors.map((v) => a.repository.load(v, a.id).then(() => true, () => false)));
    expect(results.filter(Boolean)).toHaveLength(1);
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM voice_bindings WHERE application_id = $1 AND redeemed_at IS NOT NULL AND ended_at IS NULL", [a.id]);
    expect(rows[0].n).toBe(1);
  });
  it("redeeming, ending, browser commands and creating at once does not deadlock", async () => {
    const a = await openApplication(pool);
    const work = Array.from({ length: 10 }, async (_, i) => {
      if (i % 3 === 0) return void (await voice.end(await bind(a).catch(() => ({ sessionId: a.actor.sessionId, voiceBindingId: randomUUID() }))));
      if (i % 3 === 1) return void (await a.repository.execute(a.actor, a.id, { commandId: randomUUID(), expectedRevision: 0, command: propose }));
      await a.repository.create(a.actor, { requestId: randomUUID(), start: "empty" });
    });
    const errors = (await Promise.allSettled(work)).filter((r) => r.status === "rejected").map((r) => (r as PromiseRejectedResult).reason);
    expect(errors).toEqual([]);
  });
});

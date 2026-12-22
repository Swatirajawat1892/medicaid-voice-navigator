import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callEnded, createCall, outcome, reportedSession } from "../../scripts/testing/live-call.mjs";
import { compareSession } from "@/config/realtime-models";
import { PAID_DEFAULTS, PaidRun, readLedger, spent } from "@/cost/budget";

/** Review of PR #5: how a paid call ends, and what a run reports. No browser and no provider. */
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });
function call(o: { hangUp?: () => unknown; isOver?: () => unknown } = {}) {
  const log: string[] = [];
  const c = createCall({ minutes: 2, hangUp: o.hangUp ?? (() => { log.push("hang up"); }), isOver: o.isOver ?? (() => true), settle: (over) => log.push(over ? "settled" : "kept"), onStop: (w) => log.push(`stop: ${w}`) });
  return { c, log };
}

describe("a paid call", () => {
  it("leaves no timer behind when it ends normally", async () => {
    const { c, log } = call();
    c.start();
    expect(vi.getTimerCount()).toBe(1);
    await expect(c.end()).resolves.toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(10 * 60_000); // the next call is running by now
    expect(log).toEqual(["hang up", "settled"]);
    expect(c.stopped).toBeNull();
  });
  it("is ended shortly before its limit", async () => {
    const { c, log } = call();
    c.start();
    await vi.advanceTimersByTimeAsync(114_000);
    expect(log).toEqual([]);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(log).toEqual(["stop: time limit of 2 minutes", "hang up", "settled"]);
    expect(c.stopped).toBe("time limit of 2 minutes");
    expect(vi.getTimerCount()).toBe(0);
  });
  it("is ended once, and whoever asks again waits until it is really over", async () => {
    let release!: () => void;
    const { c, log } = call({ hangUp: () => new Promise<void>((r) => { release = () => { log.push("hung up"); r(); }; }) });
    c.start();
    c.halt("provider error x");
    c.halt("something later");
    let over: boolean | null = null;
    const waiting = c.end().then((x) => { over = x; });
    await vi.advanceTimersByTimeAsync(0);
    expect(over).toBeNull(); // before, this came back at once, and the next step ran during the call
    release();
    await waiting;
    expect(over).toBe(true);
    expect(log).toEqual(["stop: provider error x", "hung up", "settled"]);
  });
  it.each<[string, { hangUp?: () => unknown; isOver: () => unknown }]>([["the button does not work", { hangUp: () => { throw new Error("no button"); }, isOver: () => false }], ["nobody can tell", { isOver: () => { throw new Error("page is gone"); } }]])("says so when %s, and keeps the reservation", async (_, o) => {
    const { c, log } = call(o);
    c.start();
    await expect(c.end()).resolves.toBe(false);
    expect(log.at(-1)).toBe("kept");
    expect(log).not.toContain("settled");
    expect(vi.getTimerCount()).toBe(0);
  });
  it("that never started has nothing to end", async () => {
    const { c, log } = call();
    await expect(c.end()).resolves.toBe(true);
    expect(log).toEqual([]);
  });
});

describe("the proof that a call is over", () => {
  const t = (...kinds: string[]) => ({ timeline: kinds.map((kind) => ({ kind })) });
  it("is only what the provider answered to our server", () => {
    expect(callEnded(t("session_ended", "call_hangup"))).toBe(true);
    expect(callEnded(t("session_ended", "call_already_ended"))).toBe(true);
    // The page looks the same in all of these: "Start voice" is back.
    for (const s of [t("session_ended", "call_hangup_failed"), t("session_ended"), t("sideband_closed"), t(), {}, null, undefined]) expect(callEnded(s)).toBe(false);
  });
  it.each([["hung up", "call_hangup", 0.2], ["hanging up failed", "call_hangup_failed", 0.72], ["no answer", "session_ended", 0.72]])("decides about the reservation: %s", async (_, kind, usd) => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), "call-")), "ledger.jsonl");
    const paid = new PaidRun({ script: "test", file, limits: { ...PAID_DEFAULTS, maxUsd: 5 } }), id = paid.begin(2.4);
    const c = createCall({ minutes: 2.4, hangUp: () => undefined, isOver: () => callEnded(t(kind)), settle: (over) => paid.settle(id, over) });
    c.start();
    await vi.advanceTimersByTimeAsync(40_000);
    expect(await c.end()).toBe(usd < 0.7);
    expect(paid.usd).toBeCloseTo(usd, 5);
    expect(spent(readLedger(file), new Date(0))).toBeCloseTo(usd, 5); // what the next script sees
  });
});

describe("the configuration, before the caller speaks", () => {
  const MINI = "gpt-realtime-2.1-mini", compare = (s: unknown) => compareSession({ model: MINI, reasoningEffort: "minimal" }, s);
  const check = async (first: { model?: string; effort?: string | null }[], later: typeof first = []) => {
    let t = 0, asked = 0;
    const seen = [...first], r = await reportedSession({ reports: () => seen, compare, ask: () => { asked++; seen.push(...later); }, now: () => t, sleep: async (ms) => { t += ms; } });
    return { r, asked, t };
  };
  it("is taken from the provider's report, without waiting or asking if it is right", async () => {
    expect(await check([{ model: MINI, effort: "minimal" }])).toEqual({ r: { kind: "provider_session", status: "as_requested", code: "as_requested", model: MINI, effort: "minimal" }, asked: 0, t: 0 });
  });
  it("the last report counts, also one that had to be asked for", async () => {
    expect((await check([{ model: MINI, effort: "low" }, { model: MINI, effort: "minimal" }])).r).toMatchObject({ code: "as_requested" });
    expect(await check([{ model: MINI, effort: null }], [{ model: MINI, effort: "minimal" }])).toMatchObject({ r: { code: "as_requested" }, asked: 1 });
  });
  it("what is missing or different stays so, and is never taken for a yes", async () => {
    expect((await check([], [])).r).toBeNull();
    expect(await check([{ model: MINI, effort: null }])).toMatchObject({ r: { status: "as_requested", code: "not_reported" }, asked: 1 });
    expect((await check([{ model: "gpt-realtime-2.1", effort: "minimal" }])).r).toMatchObject({ status: "different" });
    expect((await check([{ model: MINI, effort: "minimal" }, { model: MINI, effort: "low" }])).r).toMatchObject({ code: "different" });
  });
});

describe("the end of a run", () => {
  const ok = { ok: true }, bad = { ok: false };
  it("a rehearsal with one failed scenario is a failure, also if the error was caught", () => {
    expect(outcome({ rehearse: true, wanted: 5, done: 4, results: [bad] })).toMatchObject({ code: 1, text: expect.stringContaining("FAILED") as string });
    expect(outcome({ rehearse: true, wanted: 5, done: 5, results: [bad] }).code).toBe(1);
    expect(outcome({ rehearse: true, wanted: 5, done: 4, results: [] }).code).toBe(1); // one is missing without a word
    expect(outcome({ rehearse: true, wanted: 5, done: 5, results: [], crashed: "x" }).code).toBe(1);
    expect(outcome({ rehearse: true, wanted: 0, done: 0, results: [] }).code).toBe(1);
    expect(outcome({ rehearse: true, wanted: 5, done: 5, results: [] })).toMatchObject({ code: 2, text: expect.stringContaining("works for 5 scenarios") as string });
  });
  it("a live run passes only if every scenario was finished and checked", () => {
    expect(outcome({ rehearse: false, wanted: 1, done: 1, results: [ok, ok] }).code).toBe(0);
    for (const x of [{ done: 1, results: [ok, bad] }, { done: 0, results: [] }, { done: 1, results: [] }, { done: 1, results: [ok], crashed: "x" }]) expect(outcome({ rehearse: false, wanted: 1, ...x }).code).toBe(1);
  });
});

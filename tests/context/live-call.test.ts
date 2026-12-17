import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCall, outcome } from "../../scripts/testing/live-call.mjs";

/** Review of PR #5: how a paid call ends, and what a run reports. No browser and no provider. */
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });
function call(o: { hangUp?: () => unknown; isOver?: () => unknown } = {}) {
  const log: string[] = [];
  const c = createCall({ minutes: 2, hangUp: o.hangUp ?? (() => { log.push("hang up"); }), isOver: o.isOver ?? (() => true), settle: () => log.push("settled"), onStop: (w) => log.push(`stop: ${w}`) });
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
  it.each<[string, { hangUp?: () => unknown; isOver: () => unknown }]>([["the button does not work", { hangUp: () => { throw new Error("no button"); }, isOver: () => false }], ["nobody can tell", { isOver: () => { throw new Error("page is gone"); } }]])("says so when %s, and gives the reservation back", async (_, o) => {
    const { c, log } = call(o);
    c.start();
    await expect(c.end()).resolves.toBe(false);
    expect(log.at(-1)).toBe("settled");
    expect(vi.getTimerCount()).toBe(0);
  });
  it("that never started has nothing to end", async () => {
    const { c, log } = call();
    await expect(c.end()).resolves.toBe(true);
    expect(log).toEqual([]);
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

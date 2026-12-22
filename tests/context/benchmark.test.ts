import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_PRICES } from "@/cost/pricing";
import { estimateOf, PAID_DEFAULTS, PaidRun, proposal } from "@/cost/budget";
import { configOf, CONFIGS, ORDER, reservePerMinute, settingsFor } from "../../scripts/testing/benchmark.mjs";
import { assertComparable, failures, inputFingerprint, metricsOf, MIN_RUNS, notPlayed, type Run, summarize } from "../../scripts/testing/benchmark-measure.mjs";
import { loadRuns, saveRun, updateRun } from "../../scripts/testing/benchmark-store.mjs";
import { COVERAGE, SCENARIOS } from "../../scripts/testing/live-scenarios.mjs";
import { expectedUsd, mockedRun } from "./mocked-run";
import { play } from "./play";

/** TASK-COST-003. MOCKED provider: these show what the benchmark notices, not how any model does. */
type Name = keyof typeof SCENARIOS;
const covered = Object.values(COVERAGE) as Name[];

describe("the caller and the judge, when the assistant gets something wrong", () => {
  it("an amount heard wrongly once: denied, said again, saved right, and counted as a wrong proposal and not as a wrong save", async () => {
    const { result, error } = await play(SCENARIOS.correction, { hears: (say, turn) => (turn === 6 ? "800 dollars before taxes." : say), model: (_, right, turn) => (turn === 6 ? [["propose_answer", { value: "800" }]] : right) });
    expect(error).toBeNull();
    expect(result).toMatchObject({ finished: true, repeats: 1, denials: 1, saves: [], accuracy: { expected: 2, correct: 2 } });
    expect(result.transient).toEqual(["pending bakery/employment.gross_pay=$800.00 gross", "not read back as bakery/employment.gross_pay=$900.00 gross"]);
  });
  it("a no heard as a yes: the caller never says yes to it", async () => {
    const { result, error } = await play(SCENARIOS.yes_no, { hears: (say, turn) => (turn === 1 ? "Yes." : say) });
    expect(error).toBeNull();
    expect(result).toMatchObject({ finished: true, repeats: 1, denials: 1, saves: [] });
    expect(result.transient).toContain("pending lucia/person.is_pregnant=Yes");
  });
  it("heard wrongly every time: given up after two repetitions, nothing wrong is saved, and the run fails", async () => {
    const { run } = await mockedRun("mini-minimal", "yes_no", { hears: (say) => (say === "No." ? "Yes." : say) });
    expect(run.error).toMatch(/^still not right after 2 repetitions/);
    expect(run.result).toMatchObject({ finished: false, saves: [], accuracy: { expected: 3, correct: 0 } });
    expect(failures(run)).toEqual(expect.arrayContaining(["0 of 3 expected answers", expect.stringContaining("not completed")]));
  });
  it("a model that calls no tool does not pass", async () => {
    const { run } = await mockedRun("mini-minimal", "group", { model: () => [] });
    expect(run.result).toMatchObject({ finished: false, saves: [] });
    expect(failures(run).length).toBeGreaterThan(0);
  });
  it("a value nobody said is refused by the harness, and counted", async () => {
    const { run } = await mockedRun("mini-minimal", "correction", { model: (_, right, turn) => (turn === 6 ? [["propose_answer", { value: "9000" }]] : right) });
    expect(metricsOf(run).rejectedProposals).toBeGreaterThan(0);
    expect(metricsOf(run).rejectedWhy).not.toContain("executed");
    expect(run.result.saves).toEqual([]);
  });
  it("an old value that overwrites a change made on screen is a wrong save", async () => {
    const s = SCENARIOS.manual, stale = { ...s, steps: [s.steps[0]!, s.steps[1]!, { edit: { key: "lucia/person.served_in_military", raw: "no" } }, ...s.steps.slice(2)] };
    const { result, error } = await play(stale);
    expect(error).toMatch(/^wrong save: confirmed lucia\/person.served_in_military=No/);
    expect(result.saves.length).toBeGreaterThan(0);
  });
  it("an interruption that did not interrupt shows nothing", async () => {
    const s = SCENARIOS.interruption, { result } = await play({ ...s, steps: s.steps.slice(2) });
    expect(result.problems).toEqual([]);
    const { createCaller, createJudge } = await import("../../scripts/testing/live-scenarios.mjs");
    const { before } = await play(s), one = { ...s, steps: [{ say: "No.", cut: "Hold on a second." }] };
    const caller = createCaller(one, createJudge(one, before), { say: async () => ({ interrupted: false }), noise: async () => undefined, silence: async () => 0, edit: async () => undefined, view: async () => before, history: async () => [], focus: async () => null, mark: () => 0, heard: async () => "" });
    await caller.run();
    expect(await caller.result()).toMatchObject({ finished: false, problems: ["the assistant was not interrupted, so this showed nothing"] });
    const quiet = { ...s, steps: [{ silence: true }] }, talks = createCaller(quiet, createJudge(quiet, before), { say: async () => undefined, noise: async () => undefined, silence: async () => 1, edit: async () => undefined, view: async () => before, history: async () => [], focus: async () => null, mark: () => 0, heard: async () => "" });
    await talks.run();
    expect((await talks.result()).problems).toEqual(["1 replies to silence"]);
  });
});

describe("the same input for every configuration", () => {
  const audio = { "No.": "aaa" };
  it("has the same fingerprint although record IDs are random", async () => {
    for (const s of ["yes_no", "address", "manual"] as const) {
      const [a, b] = [await play(SCENARIOS[s]), await play(SCENARIOS[s], { context: "full" })];
      expect(inputFingerprint(SCENARIOS[s], a.before, audio), s).toBe(inputFingerprint(SCENARIOS[s], b.before, audio));
    }
  });
  it("has another one with other audio, another start or other expectations", async () => {
    const s = SCENARIOS.manual, { before, t } = await play(s), first = inputFingerprint(s, before, audio);
    expect(new Set([first, inputFingerprint(s, before, { "No.": "bbb" }), inputFingerprint(s, t.app.view(), audio), inputFingerprint({ ...s, steps: s.steps.slice(1) }, before, audio)]).size).toBe(4);
  });
  it("comes from the same caller in free and live runs, with the same background noise each time", () => {
    const live = readFileSync("scripts/smoke/bounded-context-check.mjs", "utf8");
    expect(live).toContain("createCaller(scenario, judge,");
    expect(live).not.toContain("Math.random");
  });
});

describe("measures and acceptance", () => {
  const live = async (o: Partial<Run> = {}, configName = "mini-minimal", scenario: Name = "yes_no"): Promise<Run> => {
    const { run } = await mockedRun(configName, scenario);
    return { ...run, kind: "live", at: "2026-12-17T00:00:00.000Z", code: "c1", reconciliation: { ok: true }, missingReferences: [], failedChecks: [], runner: "finished", cost: { usd: 0.03, status: "complete", inputUnknown: 0, tokens: { input_text: 1000 } }, ...o };
  };
  it("a good run passes, and one run decides nothing", async () => {
    const run = await live();
    expect(failures(run)).toEqual([]);
    expect(summarize([run]).verdict).toContain(`NOT DECIDED: fewer than ${MIN_RUNS} runs of`);
    const all = (await Promise.all(covered.map((s) => live({}, "mini-minimal", s)))).flatMap((r) => [r, r, r]);
    expect(summarize(all).verdict).toBe("PASSED");
    expect(summarize([...all, await live({ error: "x" })]).verdict).toBe("REJECTED: at least one run failed"); // it is not left out
    expect(summarize([{ ...run, kind: "mocked" }]).verdict).toMatch(/^MOCKED/);
    expect(() => summarize([run, { ...run, kind: "mocked" }])).toThrow("one kind");
    expect(() => summarize([run, { ...run, input: "other" }])).toThrow("do not belong together");
  });
  it("fails for each of these alone", async () => {
    const run = await live(), result = run.result, with_ = (o: Partial<Run>) => failures({ ...run, ...o });
    expect(with_({ result: { ...result, saves: ["confirmed x"] } })).toEqual(["wrong save: confirmed x"]);
    expect(with_({ result: { ...result, accuracy: { expected: 3, correct: 2 } } })).toEqual(["2 of 3 expected answers"]);
    expect(with_({ error: "timed out" })).toEqual(["not completed: timed out"]);
    expect(with_({ notVerified: ["effort"] })).toEqual(["not verified: effort"]);
    expect(with_({ ended: false })).toEqual(["the end of the call was not confirmed"]);
    expect(with_({ timeline: [...run.timeline, { kind: "context_selected", status: "whole", reason: "x" }] })).toEqual(["whole conversation: x"]);
    expect(with_({ timeline: [...run.timeline, ...Array.from({ length: 3 }, () => ({ kind: "response_requested", reason: "clarify" }))] })).toEqual([]); // reported, and no failure: the caller's limits decide whether a scenario was completed
    expect(with_({ result: { ...result, transient: ["pending x"] } })).toEqual([]); // reported, not a failure
    expect(failures({ ...run, result: notPlayed(SCENARIOS.yes_no), error: "no connection" })).toContain("0 of 3 expected answers");
  });
  it("a live record without its evidence, or with bad evidence, never passes", async () => {
    const run = await live(), with_ = (o: Partial<Run>) => failures({ ...run, ...o });
    expect(with_({ reconciliation: { ok: false, why: "output: 37 / 30" } })).toEqual(["usage not reconciled: output: 37 / 30"]);
    expect(with_({ reconciliation: null })).toEqual(["usage not reconciled: not compared"]);
    expect(with_({ missingReferences: ["no accepted reference to user_audio"] })).toEqual(["no accepted reference to user_audio"]);
    expect(with_({ failedChecks: ["x"] })).toEqual(["check failed: x"]);
    expect(with_({ runner: "failed: web server: x" })).toEqual(["runner: failed: web server: x"]);
    // Records of an older runner, or damaged ones.
    for (const k of ["reconciliation", "missingReferences", "failedChecks", "runner", "ended", "notVerified"] as const) { const { [k]: _, ...rest } = run; expect(_, k).toBeDefined(); expect(failures(rest as Run).length, k).toBeGreaterThan(0); }
    expect(summarize([{ ...run, reconciliation: null }]).verdict).toMatch(/^REJECTED/);
    // A full rehearsal is judged like a live call, but decides nothing.
    expect(failures({ ...run, kind: "rehearsed", reconciliation: null })).not.toEqual([]);
    expect(summarize([{ ...run, kind: "rehearsed" }]).verdict).toMatch(/^MOCKED/);
  });
  it("the record exists as a failed one from the start of the call, and is completed in place", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "bench-")), run = await live(), started: Run = { ...run, result: notPlayed(SCENARIOS.yes_no), error: "the call did not finish", timeline: [], ended: false, cost: null, reconciliation: null, runner: "broke off during the call" };
    const file = saveRun(started, dir);
    expect(failures(loadRuns(dir)[0]!).length).toBeGreaterThan(3); // a killed runner leaves this
    updateRun(file, run);
    expect(loadRuns(dir)).toHaveLength(1);
    expect(failures(loadRuns(dir)[0]!)).toEqual([]);
    expect(() => updateRun(path.join(dir, "other.json"), run)).toThrow("ENOENT");
    const script = readFileSync("scripts/smoke/bounded-context-check.mjs", "utf8");
    expect(script.indexOf("saveRun(run")).toBeLessThan(script.indexOf('name: "Start voice" }).click()'));
  });
  it("latency, and costs that are unknown or incomplete", async () => {
    const at = (ms: number) => ({ kind: "model_audio_started", sinceSpeechStoppedMs: ms }), base = await live();
    const run = { ...base, timeline: [at(1000), at(2000), at(3000)], seconds: 60 };
    const s = summarize([run, { ...run, cost: { usd: 0.01, status: "partial", inputUnknown: 4, tokens: null } }, { ...run, cost: null }]);
    expect(s).toMatchObject({ medianMs: 2000, p90Ms: 3000, withoutCost: 1, incompleteCost: 1, inputUnknown: 4 });
    expect(s.usd).toBeCloseTo(0.04, 10);
    expect(s.perConfirmed).toBeCloseTo(0.04 / 6, 10); // the call without a cost does not make it cheaper
    expect(s.per30Minutes).toBeCloseTo(0.6, 10);
    expect(summarize([{ ...run, cost: null }])).toMatchObject({ usd: null, perConfirmed: null, per30Minutes: null });
  });
  it("two configurations are compared only if one variable differs and everything else is the same", async () => {
    const a = [await live()], b = [await live({}, "mini-low")], other = await live({}, "mini-low", "manual");
    expect(assertComparable(a, b)).toBe("effort");
    expect(() => assertComparable(a, [{ ...b[0]!, input: "other" }])).toThrow("audio or initial state of yes_no differ");
    expect(() => assertComparable(a, [{ ...b[0]!, code: "c2" }])).toThrow("versions of the program differ");
    expect(() => assertComparable(a, [{ ...b[0]!, codeDirty: true }])).toThrow("uncommitted");
    expect(() => assertComparable(a, [other, ...b])).toThrow("scenarios differ");
    expect(() => assertComparable(a, [{ ...b[0]!, config: CONFIGS["large-low"]! }])).toThrow("model and effort differ");
  });
  it("records are kept apart, never overwritten, and never skipped", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "bench-")), run = await live(), file = saveRun(run, dir);
    expect(loadRuns(dir)).toHaveLength(1);
    expect(failures(loadRuns(dir)[0]!)).toEqual([]);
    expect(() => saveRun(run, dir)).toThrow("EEXIST");
    expect(loadRuns(path.join(dir, "nothing"))).toEqual([]);
    writeFileSync(`${file}.broken.json`, "{");
    expect(() => loadRuns(dir)).toThrow();
  });
});

describe("configurations and budgets", () => {
  it("every topic the owner named has a scenario", () => {
    expect(Object.keys(COVERAGE)).toHaveLength(9);
    for (const s of covered) expect(SCENARIOS[s], s).toBeDefined();
  });
  it("variants change one value; unknown names are refused", () => {
    expect(configOf("mini-minimal")).toEqual({ model: "gpt-realtime-2.1-mini", effort: "minimal", context: "bounded", input: "audio" });
    expect(configOf("mini-minimal:full")).toMatchObject({ context: "full", input: "audio" });
    expect(configOf("mini-minimal:text")).toMatchObject({ context: "bounded", input: "text" });
    for (const x of ["", "constructor", "mini", "mini-minimal:x", "mini-minimal:full:text"]) expect(configOf(x), x).toBeNull();
  });
  it("nothing that decides about safety is a setting of a configuration", () => {
    for (const n of ORDER) expect(Object.keys(settingsFor(CONFIGS[n]!)).sort()).toEqual(["OPENAI_REALTIME_MODEL", "OPENAI_REALTIME_REASONING", "VOICE_CONTEXT", "VOICE_INPUT_MODE"]);
  });
  it("the reservation depends on the model, and stays well above what arithmetic expects", async () => {
    const mini = reservePerMinute("gpt-realtime-2.1-mini", DEFAULT_PRICES);
    expect(mini).toBe(0.1);
    expect(reservePerMinute("gpt-realtime-2.1", DEFAULT_PRICES)).toBe(0.3);
    expect(reservePerMinute("another-model", DEFAULT_PRICES)).toBe(0.3);
    for (const s of covered) expect(expectedUsd((await mockedRun("mini-minimal", s)).played.t, "gpt-realtime-2.1-mini") * 3, s).toBeLessThan(SCENARIOS[s].minutes * mini);
    const one = { id: "correction", title: "t", calls: 1, minutes: 2.4, usdPerMinute: mini };
    expect(estimateOf([one], PAID_DEFAULTS)).toBeCloseTo(0.24, 10);
    expect(proposal("x", [one], PAID_DEFAULTS)).toContain("Estimated maximum: $0.24 at $0.10 a minute");
    expect(proposal("x", [one], PAID_DEFAULTS)).toContain("--max-usd=0.30");
  });
  it("the rate of a call is used for its reservation, its length, and when its end is not confirmed", () => {
    let now = Date.UTC(2026, 0, 2);
    const run = () => new PaidRun({ script: "t", file: path.join(mkdtempSync(path.join(tmpdir(), "paid-")), "l.jsonl"), now: () => now, limits: { ...PAID_DEFAULTS, maxUsd: 1 } });
    const a = run(), id = a.begin(2, { usdPerMinute: 0.1 });
    expect(a.usd).toBeCloseTo(0.2, 10);
    now += 60_000;
    a.settle(id, true);
    expect(a.usd).toBeCloseTo(0.1, 10);
    const b = run(), other = b.begin(2, { usdPerMinute: 0.1 });
    now += 60_000;
    b.settle(other, false);
    expect(b.usd).toBeCloseTo(0.2, 10);
    expect(() => run().begin(1, { usdPerMinute: 0 })).toThrow();
  });
});

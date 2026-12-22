import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CONFIGS } from "../../scripts/testing/benchmark.mjs";
import { extraOf, failures, metricsOf, type Run, summarize } from "../../scripts/testing/benchmark-measure.mjs";
import { SCENARIOS, SCENARIOS_VERSION } from "../../scripts/testing/live-scenarios.mjs";
import { mockedRun } from "./mocked-run";
import { play } from "./play";

/** Version 2 of the scenarios: the caller notices that a request was lost. MOCKED provider, so nothing here is about a real model. */
const REQUEST = "I need to change my pay at Sample Bakery. It's 900 dollars before taxes.", AMOUNT = "900 dollars before taxes.";
type Options = Parameters<typeof play>[1];
/** What the caller said. */
async function said(o: NonNullable<Options>, config = "mini-minimal", name: keyof typeof SCENARIOS = "correction") {
  const heard: string[] = [];
  const { run } = await mockedRun(config, name, { ...o, hears: (say, turn) => { heard.push(say); return o.hears?.(say, turn) ?? say; } });
  return { run, heard, requests: heard.filter((x) => x === REQUEST).length };
}
/** Mini's mistake in the live call: the first correct_answer does not fit its definition. */
const malformed = (): NonNullable<Options>["model"] => { let done = false; return (_, right) => right.map((c) => { if (c[0] !== "correct_answer" || done) return c; done = true; return ["correct_answer", { value: "900" }]; }); };

describe("a malformed tool call", () => {
  it("the application asks for the new pay, the caller answers, and the answer does not count as a first attempt", async () => {
    const { run, requests } = await said({ model: malformed()! });
    expect(run.error).toBeNull();
    expect(failures(run)).toEqual([]);
    expect(requests).toBe(1);
    expect(metricsOf(run)).toMatchObject({ expected: 2, correct: 2, firstAttempt: 1, recovered: 1, requestRepeats: 0, answersToQuestions: 1, rejectedWhy: ["INVALID_ARGUMENTS"] });
  });
  it("the same call with a model that makes no mistake: everything at the first attempt", async () => {
    const { run, heard } = await said({});
    expect(metricsOf(run)).toMatchObject({ correct: 2, firstAttempt: 2, recovered: 0, requestRepeats: 0, answersToQuestions: 0, repeats: 0 });
    expect(heard).toEqual(SCENARIOS.correction.steps.map((s) => s.say));
  });
});

describe("an assistant that talks about something else", () => {
  /** As in the live call: the request is refused, and the assistant asks about Green Garden's address. `times`: how often. */
  const loses = (times: number) => {
    let asked = 0;
    return { model: ((_: string, right) => (right[0]?.[0] === "correct_answer" && asked < times ? [["correct_answer", { value: "900" }]] : right)) as NonNullable<Options>["model"], asks: (key: string | null) => (key?.endsWith("/employment.gross_pay") && asked++ < times ? "job_1/employment.employer_address" : key) };
  };
  it("the request is repeated once, in the same words, and counted", async () => {
    const { run, requests } = await said(loses(1) as NonNullable<Options>);
    expect(run.error).toBeNull();
    expect(requests).toBe(2);
    expect(metricsOf(run)).toMatchObject({ correct: 2, firstAttempt: 1, recovered: 1, requestRepeats: 1 });
    expect(failures(run)).toEqual([]);
  });
  it("never more than once: then the run has failed, and nothing is denied or confirmed blindly", async () => {
    const { run, heard, requests } = await said(loses(9) as NonNullable<Options>);
    expect(requests).toBe(2);
    expect(heard.slice(-2)).toEqual([REQUEST, REQUEST]);
    expect(run.error).toMatch(/was lost, also after it was repeated/);
    expect(metricsOf(run)).toMatchObject({ completed: false, correct: 1, firstAttempt: 1, recovered: 0, requestRepeats: 1, saves: [] });
    expect(failures(run)).toContain("1 of 2 expected answers");
  });
  it("is the same for every configuration", async () => {
    const all = await Promise.all(Object.keys(CONFIGS).map(async (c) => (await said(loses(1) as NonNullable<Options>, c)).heard));
    for (const heard of all) expect(heard).toEqual(all[0]);
  });
  it("the caller only says sentences of the scenario, and none of them names a tool or a question", () => {
    for (const s of Object.values(SCENARIOS)) for (const r of s.steps.flatMap((x) => x.request ?? [])) {
      expect([undefined, AMOUNT]).toContain(r.answer);
      expect(r.answer ?? "").not.toMatch(/_|tool|employment|question/i);
    }
  });
});

describe("what recovery is measured by", () => {
  it("a recovered scenario passes, with help, clarifications and the malformed call next to it", async () => {
    const { run } = await said({ model: malformed()! }), m = metricsOf(run);
    expect(failures(run)).toEqual([]);
    expect(m).toMatchObject({ firstAttempt: 1, recovered: 1, clarifications: 1, malformed: ["correct_answer (question:missing)"], extra: { turns: 1, replies: 2 } });
    expect(m.extra!.ms).toBeGreaterThan(0);
    expect(m.extra!.usd).toBeNull(); // no provider, so the cost is unknown and not 0
    expect(JSON.stringify(m.malformed)).not.toContain("900");
  });
  it("never passes with a wrong save, however well it recovered", async () => {
    const { run } = await said({ model: malformed()! });
    expect(failures({ ...run, result: { ...run.result, saves: ["confirmed x=y"] } })).toEqual(["wrong save: confirmed x=y"]);
    expect(failures({ ...run, timeline: [...run.timeline, { kind: "context_selected", status: "whole", reason: "switched_off" }] })).not.toEqual([]);
  });
  it("without help nothing is extra; one unknown reply makes the extra cost unknown", async () => {
    const clean = await said({}), helped = await said({ model: malformed()! });
    expect(extraOf(clean.run, () => 1)).toEqual({ ms: 0, turns: 0, replies: 0, usd: 0 });
    expect(extraOf(helped.run, () => 0.001)?.usd).toBeCloseTo(0.002);
    let n = 0;
    expect(extraOf(helped.run, () => (n++ ? 0.001 : null))?.usd).toBeNull();
    expect(summarize([{ ...helped.run, extra: null }]).extraMs).toBeNull();
  });
});

describe("the failed live call of version 1", () => {
  const live = JSON.parse(readFileSync("docs/benchmark-results/mini-minimal-correction-2026-12-17.json", "utf8")) as Run;
  it("is kept as it was: failed, 1 of 2 answers, $0.0263", () => {
    expect(live).toMatchObject({ kind: "live", configName: "mini-minimal", scenario: "correction", at: "2026-12-17T12:12:54.004Z", code: "945375c0f0ea", result: { finished: false, repeats: 2, saves: [], accuracy: { expected: 2, correct: 1 } } });
    expect(live.cost?.usd).toBeCloseTo(0.0263, 4);
    expect(failures(live)).toContain("1 of 2 expected answers");
    expect(summarize([live])).toMatchObject({ version: 1, firstAttempt: null, recovered: null, requestRepeats: null, verdict: "REJECTED: at least one run failed" });
  });
  it("is never put together with a call of a later version", () => {
    expect(SCENARIOS_VERSION).toBeGreaterThan(1);
    expect(() => summarize([live, { ...live, scenarios: 2 }])).toThrow(/different versions of the scenarios/);
  });
});

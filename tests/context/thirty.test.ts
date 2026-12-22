import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { failures, metricsOf } from "../../scripts/testing/benchmark-measure.mjs";
import { COVERAGE, SCENARIOS } from "../../scripts/testing/live-scenarios.mjs";
import { mockedRun } from "./mocked-run";

/**
 * The 30-minute scenario, prepared for a live cost check. MOCKED provider: it shows that the dialogue runs through and how the
 * input would grow by estimate; it says nothing about a real model or its tokens.
 */
const thirds = (xs: number[]) => { const q = Math.floor(xs.length / 3), avg = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length; return [avg(xs.slice(0, q)), avg(xs.slice(-q))] as const; };

describe("the 30-minute scenario", () => {
  const file = JSON.parse(readFileSync("scripts/testing/scenarios/thirty.json", "utf8")) as { turns: number; steps: { say: string; confirmed?: string[] }[] };
  it("is a whole application of 22-28 minutes, not one of the nine that decide whether a configuration passes", () => {
    expect(file.turns).toBeGreaterThanOrEqual(100);
    expect(SCENARIOS.thirty.minutes).toBeLessThanOrEqual(28);
    expect(Object.values(COVERAGE)).not.toContain("thirty");
    expect(file.steps.filter((s) => s.confirmed?.length).length).toBeGreaterThanOrEqual(40);
  });
  it("has what people do: a question about a question, a repetition, a denied read-back, a skip and a late correction", () => {
    const said = file.steps.map((s) => s.say);
    for (const x of ["What does that mean?", "Sorry, can you repeat that?", "Hold on, what was the question?", "No, that's not right.", "Skip that for now, please."]) expect(said).toContain(x);
    expect(said.findIndex((x) => x.startsWith("I need to change my date of birth"))).toBeGreaterThan(90);
  });
  it("needs few recordings: every sentence is recorded once", () => {
    expect(new Set(file.steps.map((s) => s.say)).size).toBeLessThan(40);
  });
  it.each(["mini-minimal", "mini-minimal:full"])("runs through with a model that makes no mistakes (%s), with everything right and nothing wrong saved", async (config) => {
    const { run } = await mockedRun(config, "thirty");
    expect(failures(run)).toEqual([]);
    expect(metricsOf(run)).toMatchObject({ saves: [], recovered: 0 });
    expect(run.result.accuracy.correct).toBe(run.result.accuracy.expected);
  }, 120_000);
  it("by ESTIMATE: replies in which the model works (tool calls) stay level with bounded context and grow with full context", async () => {
    // Spoken replies here are mostly one given sentence, sent without the conversation in both modes, so they are the same.
    const tools = async (config: string) => (await mockedRun(config, "thirty")).played.t.requests.filter((r) => r.toolChoice !== "none").map((r) => r.inputText + r.inputAudio);
    const [b0, b1] = thirds(await tools("mini-minimal")), [f0, f1] = thirds(await tools("mini-minimal:full"));
    expect(b1 / b0).toBeLessThan(1.25);
    expect(f1 / f0).toBeGreaterThan(2);
  }, 240_000);
});

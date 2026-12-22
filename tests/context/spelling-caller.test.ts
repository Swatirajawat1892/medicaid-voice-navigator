import { describe, expect, it } from "vitest";
import { CONFIGS } from "../../scripts/testing/benchmark.mjs";
import { failures, metricsOf } from "../../scripts/testing/benchmark-measure.mjs";
import { SCENARIOS, SCENARIOS_VERSION, spellingPhrases, spellingReply } from "../../scripts/testing/live-scenarios.mjs";
import { mockedRun } from "./mocked-run";

/** Scenarios version 3: the caller of a spelling answers what it hears, like a person, and knows nothing else but its name. MOCKED. */
const FULL = "Emily, E, M, I, L, Y.";
describe("what the caller says to what it hears", () => {
  it.each<[string, string | null, boolean]>([
    ["Got it: E, M, I. Please go on.", "L, Y.", false],
    ["E, M, I, L.", "Y.", false],
    ["E, M, I, L, Y. Please go on, one letter at a time. When you're done, just say: that's it.", "That's it.", false],
    ["Sorry, I didn't catch those letters. I have E. Which letters come after E?", "M, I, L, Y.", true],
    ["Sorry, I didn't catch those letters. I have E, M, I. Which letters come after I?", "L, Y.", true],
    ["Sorry, I didn't catch those letters. I have E, X. Which letters come after X?", "Start over.", true],
    ["E, X.", "Start over.", true],
    ["I'm not sure about the fourth letter. Which letter is fourth?", "L.", true],
    ["Sorry, I have more letters than the name Emily has. Please spell it again from the start.", FULL, true],
    ["Which letters does it start with?", "E, M, I, L, Y.", true],
    ["Sorry, I didn't catch that. What is the contact person's first name?", FULL, true],
    ["I have Emily, spelled E-M-I-L-Y. Is that right?", null, false],
    ["What is the best phone number to reach the contact person?", null, false],
  ])("%j -> %j", (heard, say, help) => {
    const r = spellingReply(heard, "Emily");
    expect(r?.say ?? null).toBe(say);
    if (r) expect(r.help).toBe(help);
  });
  it("only says what was recorded beforehand, the same for every configuration", () => {
    const can = new Set(spellingPhrases("Emily"));
    for (const heard of ["Got it: E. Please go on.", "E, M.", "E, M, I.", "E, M, I, L.", "E, M, I, L, Y.", "I have E. Which letters come after E?", "I have E, M. Which letters come after M?", "Which letter is second?", "Which letter is fifth?", "Please spell it again from the start.", "Which letters does it start with?", "E, X.", "Sorry, I didn't catch that."]) {
      const r = spellingReply(heard, "Emily");
      if (r) expect(can.has(r.say), heard).toBe(true);
    }
    expect(spellingPhrases("Emily").length).toBeLessThanOrEqual(14);
  });
  it("knows nothing about tools, answers or the application: only the words it heard and its own name", () => {
    expect(spellingReply.length).toBe(2);
    expect(String(spellingReply)).not.toMatch(/propose|tool|candidate|pending|applicant\./);
  });
});

describe("whole calls with a mocked provider", () => {
  it("version 3", () => expect(SCENARIOS_VERSION).toBe(3));
  it("a model that does everything right: the caller only goes on, nothing counts as help", async () => {
    const { run } = await mockedRun("mini-minimal", "spelling");
    expect(failures(run)).toEqual([]);
    expect(run.result).toMatchObject({ spellingHelp: 0, accuracy: { expected: 1, correct: 1, firstAttempt: 1 } });
  });
  it("unclear letters: the caller answers what is missing, the name is right, and it was recovered, not right at first", async () => {
    const { run } = await mockedRun("mini-minimal", "spelling", { unsure: (say) => say === "Emily, E, M, I." });
    expect(failures(run)).toEqual([]);
    expect(run.result.spellingHelp).toBeGreaterThan(0);
    expect(metricsOf(run)).toMatchObject({ correct: 1, firstAttempt: 0, recovered: 1, saves: [] });
  });
  it("the same course for every configuration", async () => {
    const seen = await Promise.all(Object.keys(CONFIGS).map(async (c) => { const said: string[] = []; await mockedRun(c, "spelling", { hears: (s) => { said.push(s); return s; }, unsure: (s) => s === "Emily, E, M, I." }); return said; }));
    for (const s of seen) expect(s).toEqual(seen[0]);
  });
  it("an assistant that never finishes: the caller stops after its limit, and nothing is saved", async () => {
    const { run } = await mockedRun("mini-minimal", "spelling", { model: () => [] });
    expect(run.result.saves).toEqual([]);
    expect(failures(run).length).toBeGreaterThan(0);
  });
  it("the spelling of version 2 has no place in version 3", () => {
    expect(SCENARIOS.spelling.steps.map((s) => s.say)).not.toContain("L, Y.");
  });
});

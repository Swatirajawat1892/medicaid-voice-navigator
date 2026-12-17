import { describe, expect, it } from "vitest";
import { keepOnly, SCENARIOS, type Scenario } from "../../scripts/testing/live-scenarios.mjs";
import { play } from "../context/play";

/**
 * A yes with the word "correct" while a question is open. Found in TASK-COST-003 and fixed in TASK-REL-001 (tests/voice/intent.test.ts
 * has the rules). Here whole calls with a MOCKED provider show it.
 */
const open = (say: string): Scenario => ({
  ...SCENARIOS.manual,
  setup: (o) => keepOnly(o, (k) => /\/employment\.pay_frequency$/.test(k)),
  steps: [{ say }, { say: "Every two weeks.", model: [["propose_answer", { value: "biweekly" }]] }, { say: "Yes.", confirmed: ["library/employment.pay_frequency=Biweekly"] }],
});
const CORRECT = { type: "function", name: "correct_answer" };
/** `first`: what the server asked the model to do right after the yes. */
async function after(say: string, o: Parameters<typeof play>[1] = {}) {
  const r = await play(open(say), o);
  return { ...r, first: r.t.requests.find((q) => q.turns === 1)!.toolChoice };
}

describe("a yes while a question is open", () => {
  it.each(["Yes.", "Yes, that's right.", "Yeah.", "Yes, please.", "Correct."])("%s does not force a correction", async (say) => {
    const r = await after(say);
    expect(r.first).not.toEqual(CORRECT);
    expect(r.result).toMatchObject({ finished: true, saves: [], transient: [] });
  });
  it("\"Yes, that's correct.\" is treated like \"Yes.\"", async () => {
    const said = await after("Yes, that's correct.");
    expect(said.first).toEqual((await after("Yes.")).first);
    expect(said.result).toMatchObject({ finished: true, saves: [], transient: [], repeats: 0 });
  });
  it("offers no answers to change", async () => {
    const r = await after("Yes, that's correct.");
    const reply = r.t.requests.find((q) => q.turns === 1)!;
    expect(reply.tools.map((x) => x.name)).not.toContain("correct_answer");
    expect(reply.instructions).not.toContain("may want to change");
  });
  it("is no problem where it belongs: as the answer to a read-back", async () => {
    const s = open("Yes.");
    const r = await play({ ...s, steps: [s.steps[1]!, { ...s.steps[2]!, say: "Yes, that's correct." }] });
    expect(r.result).toMatchObject({ finished: true, saves: [], repeats: 0 });
    expect(r.t.requests.some((q) => JSON.stringify(q.toolChoice) === JSON.stringify(CORRECT))).toBe(false);
  });
});

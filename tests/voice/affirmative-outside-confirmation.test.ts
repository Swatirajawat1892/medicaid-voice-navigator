import { describe, expect, it } from "vitest";
import { keepOnly, SCENARIOS, type Scenario } from "../../scripts/testing/live-scenarios.mjs";
import { play } from "../context/play";

/**
 * KNOWN ISSUE, found in TASK-COST-003 and NOT fixed here (docs/TASKS.md). Needed for it, all at once:
 * 1. A question is open, not a read-back.
 * 2. The caller says a yes with the word "correct", which `wantsOther` (src/core/voice/conversation.ts) takes for a wish to change.
 * 3. Another word of it is found in a saved answer (`correctable`). "Yes" is found in every answer that was saved as "Yes".
 * Then the tool `correct_answer` is forced, and the conversation may go back to an answer nobody wanted to change.
 *
 * "TODAY" describes what happens now, so that a change is noticed. "WANTED" is expected to fail until the issue is fixed; Vitest
 * reports it as soon as it passes. MOCKED provider.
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
  it("TODAY: \"Yes, that's correct.\" forces the correction tool", async () => {
    expect((await after("Yes, that's correct.")).first).toEqual(CORRECT);
  });
  it.each(["yes", "no", "biweekly"])("TODAY: a model that then names a saved answer and the value \"%s\" saves nothing", async (value) => {
    let named = "";
    const r = await after("Yes, that's correct.", { model: (_, right, turn) => (turn === 1 ? [["correct_answer", (i: string) => { named = /^- (\S+): /m.exec(i)?.[1] ?? ""; return { question: named, value }; }]] : right) });
    expect(named).not.toBe("");
    expect(r.result.saves).toEqual([]);
    // Nothing that was saved has changed, whatever is pending or asked now.
    expect(r.t.app.s.log.filter((x) => x.revision > r.before.revision && x.command.type === "confirm" && "address" in x.command && x.command.address.fieldId !== "employment.pay_frequency")).toEqual([]);
  });
  it("is no problem where it belongs: as the answer to a read-back", async () => {
    const s = open("Yes.");
    const r = await play({ ...s, steps: [s.steps[1]!, { ...s.steps[2]!, say: "Yes, that's correct." }] });
    expect(r.result).toMatchObject({ finished: true, saves: [], repeats: 0 });
    expect(r.t.requests.some((q) => JSON.stringify(q.toolChoice) === JSON.stringify(CORRECT))).toBe(false);
  });
  it.fails("WANTED: \"Yes, that's correct.\" is treated like \"Yes.\"", async () => {
    expect((await after("Yes, that's correct.")).first).toEqual((await after("Yes.")).first);
  });
});

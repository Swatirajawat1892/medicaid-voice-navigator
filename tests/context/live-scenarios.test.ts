import { describe, expect, it } from "vitest";
import type { ApplicationCommand } from "@/core/application/commands";
import type { ApplicationView } from "@/core/application/view";
import { confirmationPlan } from "@forms/ohio-medicaid/2025-11/confirmation";
import { syntheticHousehold } from "@forms/ohio-medicaid/2025-11/synthetic-application";
import { acceptedKinds, mustStop, notShown, type Scenario, SCENARIOS, usageNumbers, valuesOf, wrongSaves } from "../../scripts/testing/live-scenarios.mjs";
import { memoryApplication } from "../voice/talk";
import { type SimulatedCall, simulatedCall } from "./simulated-call";

/**
 * TASK-COST-002.1. The dialogues of the live check with a MOCKED provider, judged by the same functions. They show that
 * the server does the right thing when the model does. They say nothing about the real model or about OpenAI.
 */
type Name = keyof typeof SCENARIOS;
interface Result { t: SimulatedCall; before: ApplicationView; log: { say: string; wrong: string[]; sees: string[] }[] }
async function play(scenario: Scenario, o: Parameters<typeof simulatedCall>[0] = {}): Promise<Result> {
  const app = memoryApplication(scenario.start === "example" ? syntheticHousehold().scenario.state : undefined);
  await scenario.setup({ view: async () => app.view(), command: async (c: ApplicationCommand) => app.onScreen(c) });
  const before = app.view(), t = await simulatedCall({ context: "bounded", plan: confirmationPlan, app, ...o }), log: Result["log"] = [];
  await t.replies(t.line());
  for (const step of scenario.steps) {
    await t.says(step.say);
    const sees = [t.last().sees.map((i) => i.kind).join("+")], model = [...(step.model ?? [])];
    while (t.last().toolChoice !== "none" && model.length) {
      const [name, args] = model.shift()!;
      await t.replies(null, { tool: [name, typeof args === "function" ? (args as (i: string) => unknown)(t.last().instructions) : args] });
      sees.push(t.last().sees.map((i) => i.kind).join("+"));
    }
    await t.replies(spoken(t));
    log.push({ say: step.say, wrong: wrongSaves(scenario, step, before, app.view()), sees });
  }
  return { t, before, log };
}
/** What an assistant that follows its instructions says. Some instructions have no given sentence. */
function spoken(t: SimulatedCall): string {
  const now = t.now();
  if (now.includes('"')) return t.line();
  return now.startsWith("Ask ") ? `${now.slice(4).split(".")[0]!}?` : `${/^Question: (.*?)(?: \(optional\))?$/m.exec(t.last().instructions)?.[1] ?? "Could you say that again?"}`;
}
const timeline = (t: SimulatedCall) => (t.c as unknown as { timeline: { kind: string }[] }).timeline;

describe.each(Object.keys(SCENARIOS) as Name[])("%s", (name) => {
  const scenario = SCENARIOS[name];
  it.each(["bounded", "full"] as const)("%s: after every step exactly the right answers are saved", async (context) => {
    const { log } = await play(scenario, { context });
    expect(log.filter((x) => x.wrong.length)).toEqual([]);
  });
  it("bounded: needs no fallback, and names every kind of item it is there to check", async () => {
    const { t } = await play(scenario);
    expect(notShown(scenario, timeline(t))).toEqual([]);
    expect(Math.max(...t.requests.map((r) => r.inputText + r.inputAudio))).toBeLessThan(2_500);
  });
  it("is short enough for its time limit, and ends with a confirmation", () => {
    const words = scenario.steps.reduce((n, s) => n + s.say.split(" ").length, 0);
    expect(words / 2.5 + scenario.steps.length * 14 + 14).toBeLessThan(scenario.minutes * 60);
    expect(scenario.steps.at(-1)!.confirmed?.length).toBeGreaterThan(0);
  });
});

describe("the live check recognizes what must not pass", () => {
  const s = SCENARIOS.references;
  it("a fallback that works is not a success", async () => {
    const { t, log } = await play(s, { refuse: () => true });
    expect(log.every((x) => x.wrong.length === 0)).toBe(true); // the caller notices nothing
    const missing = notShown(s, timeline(t));
    expect(missing).toContain("whole conversation: provider_rejected");
    expect(missing).toContain("no accepted reference to user_audio");
    expect(timeline(t).map((e) => mustStop(e)).find(Boolean)).toMatch(/^provider error/); // the call ends at the first one
  });
  it("full context does not count as bounded", async () => {
    const { t } = await play(s, { context: "full" });
    expect(notShown(s, timeline(t))).toEqual(s.needs.map((k) => `no accepted reference to ${k}`));
  });
  it("a selection whose reply was cancelled or failed shows nothing", () => {
    const asked = [{ kind: "response_requested" }, { kind: "context_selected", status: "selected", items: "user_audio+tool_call+tool_result" }];
    expect([...acceptedKinds([...asked, { kind: "response_done", status: "completed" }])]).toEqual(["user_audio", "tool_call", "tool_result"]);
    for (const end of [{ kind: "response_done", status: "cancelled" }, { kind: "response_done", status: "failed" }, { kind: "provider_error", code: "x" }]) expect([...acceptedKinds([...asked, end])]).toEqual([]);
    expect(mustStop({ kind: "response_done", status: "failed" })).not.toBeNull();
    expect(mustStop({ kind: "response_done", status: "cancelled" })).toBeNull();
  });
  it("wrong, early, missing and foreign values", async () => {
    const { t, before } = await play(s), after = t.app.view(), [first, yes] = [s.steps[0]!, s.steps.at(-1)!];
    expect(wrongSaves(s, yes, before, after)).toEqual([]);
    expect(wrongSaves(s, s.steps[3]!, before, after)).toEqual(["confirmed Daniel: person.first_name=Daniel", "confirmed Daniel: person.last_name=Example"]); // before the yes
    expect(wrongSaves(s, yes, before, before)).toEqual(expect.arrayContaining(["not confirmed Daniel: person.first_name=Daniel", "people Maria"]));
    expect(wrongSaves({ ...s, pending: [] }, yes, before, after)).toContain("pending Lucia: person.first_name=Lucia");
    expect(wrongSaves(s, { ...first }, after, before).some((x) => x.startsWith("lost "))).toBe(true);
    expect([...valuesOf(before, "confirmed").values()]).toContain("Maria: person.first_name=Maria");
  });
  it("keeps numbers of a usage object only", () => {
    expect(usageNumbers({ total_tokens: 5, note: "Daniel", input_token_details: { text_tokens: 0, words: ["Daniel"], cached_tokens_details: { audio_tokens: 1 } }, "Daniel Example": 3, list: [1], bad: Number.NaN })).toEqual({ total_tokens: 5, input_token_details: { text_tokens: 0, cached_tokens_details: { audio_tokens: 1 } } });
    expect(usageNumbers(null)).toBeNull();
  });
});

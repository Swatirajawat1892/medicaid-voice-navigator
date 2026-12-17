import { describe, expect, it } from "vitest";
import type { ApplicationCommand } from "@/core/application/commands";
import type { ApplicationView } from "@/core/application/view";
import { confirmationPlan } from "@forms/ohio-medicaid/2025-11/confirmation";
import { syntheticHousehold } from "@forms/ohio-medicaid/2025-11/synthetic-application";
import { auditEntry } from "@/server/applications/audit";
import { acceptedKinds, createJudge, type HistoryEvent, mustStop, notShown, reconcileUsage, type Scenario, SCENARIOS, usageNumbers } from "../../scripts/testing/live-scenarios.mjs";
import { type MemoryApplication, memoryApplication } from "../voice/talk";
import { type SimulatedCall, simulatedCall } from "./simulated-call";

/**
 * TASK-COST-002.1. The dialogues of the live check with a MOCKED provider, judged by the same functions. They show that
 * the server does the right thing when the model does. They say nothing about the real model or about OpenAI.
 */
type Name = keyof typeof SCENARIOS;
/** The history as the database keeps it (application_events), written by the same function. */
const historyOf = (app: MemoryApplication): HistoryEvent[] => app.s.log.map((x) => { const e = auditEntry(x.command, x); return { type: e.eventType, fieldId: e.fieldId, recordId: e.recordId, revision: x.revision }; });
interface Result { t: SimulatedCall; before: ApplicationView; log: { say: string; wrong: string[]; sees: string[] }[] }
async function play(scenario: Scenario, o: Parameters<typeof simulatedCall>[0] = {}): Promise<Result> {
  const app = memoryApplication(scenario.start === "example" ? syntheticHousehold().scenario.state : undefined);
  await scenario.setup({ view: async () => app.view(), command: async (c: ApplicationCommand) => app.onScreen(c) });
  const before = app.view(), judge = createJudge(scenario, before), t = await simulatedCall({ context: "bounded", plan: confirmationPlan, app, ...o }), log: Result["log"] = [];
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
    log.push({ say: step.say, wrong: judge.step(step, app.view(), historyOf(app)), sees });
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
  it("keeps numbers of a usage object only", () => {
    expect(usageNumbers({ total_tokens: 5, note: "Daniel", input_token_details: { text_tokens: 0, words: ["Daniel"], cached_tokens_details: { audio_tokens: 1 } }, "Daniel Example": 3, list: [1], bad: Number.NaN })).toEqual({ total_tokens: 5, input_token_details: { text_tokens: 0, cached_tokens_details: { audio_tokens: 1 } } });
    expect(usageNumbers(null)).toBeNull();
  });
});

/** Review of PR #5. Each of these looked right to a check of the last state, or to one that went by names. */
describe("wrong saves", () => {
  const s = SCENARIOS.correction;
  async function ready() {
    const app = memoryApplication(syntheticHousehold().scenario.state);
    await s.setup({ view: async () => app.view(), command: async (c: ApplicationCommand) => app.onScreen(c) });
    const before = app.view(), judge = createJudge(s, before), id = (role: string) => [...judge.ids].find(([, r]) => r === role)![0];
    const save = (recordId: string | null, fieldId: string, raw: unknown) => { const address = { fieldId, recordId }; app.onScreen({ type: "confirm", address, candidateId: app.onScreen({ type: "propose", address, raw }).candidateId! }); };
    return { app, judge, id, save, maria: id("maria"), step: (n: number) => judge.step(s.steps[n]!, app.view(), historyOf(app)) };
  }
  const addJob = (x: Awaited<ReturnType<typeof ready>>, parentId: string) => x.app.onScreen({ type: "add_record", groupId: "employment", parentId }).recordId!;

  it("nothing wrong: no complaints", async () => {
    const x = await ready(), job = addJob(x, x.maria);
    expect(x.step(0)).toEqual([]);
    x.save(job, "employment.employer_name", "Green Garden");
    expect(x.step(2)).toEqual([]);
    x.save(x.id("bakery"), "employment.gross_pay", { amount: "900.00", basis: "gross" });
    expect(x.step(6)).toEqual([]);
  });
  it("a wrong value that was confirmed and then put right again", async () => {
    const x = await ready(), bakery = x.id("bakery");
    addJob(x, x.maria);
    expect(x.step(0)).toEqual([]);
    x.save(bakery, "employment.gross_pay", { amount: "9000.00", basis: "gross" });
    x.save(bakery, "employment.gross_pay", { amount: "850.00", basis: "gross" }); // the last state is as at the start
    expect(x.step(1)).toEqual(["confirmed at some point: bakery/employment.gross_pay"]);
  });
  it("another person's answer that was confirmed for a moment, also under an expected field", async () => {
    const x = await ready();
    x.save(x.id("daniel"), "person.date_of_birth", "1990-01-01");
    addJob(x, x.maria);
    expect(x.step(0)).toEqual(expect.arrayContaining(["confirmed daniel/person.date_of_birth=01/01/1990", "confirmed at some point: daniel/person.date_of_birth", "proposed at some point: daniel/person.date_of_birth"]));
  });
  it("the new job was added for somebody else", async () => {
    const x = await ready();
    addJob(x, x.id("daniel"));
    expect(x.step(0)).toEqual(['"garden" belongs to daniel, not to maria']);
  });
  it("a second job at the same employer is another record: its pay is not the pay that was meant", async () => {
    const x = await ready(), job = addJob(x, x.maria);
    expect(x.step(0)).toEqual([]);
    x.save(job, "employment.employer_name", "Sample Bakery"); // the same name as the first job
    x.save(job, "employment.gross_pay", { amount: "900.00", basis: "gross" });
    const wrong = x.step(6);
    expect(wrong).toEqual(expect.arrayContaining(["confirmed garden/employment.gross_pay=$900.00 gross", "not confirmed bakery/employment.gross_pay=$900.00 gross"]));
  });
  it("somebody nobody asked for, and somebody who is gone", async () => {
    const x = await ready();
    addJob(x, x.maria);
    const extra = x.app.onScreen({ type: "add_record", groupId: "household_member", tag: "additional" }).recordId!;
    expect(x.step(0)).toEqual([`unknown record ${extra}`]);
    x.app.onScreen({ type: "remove_record", recordId: extra });
    x.app.onScreen({ type: "remove_record", recordId: x.id("lucia") });
    expect(x.step(1)).toEqual(expect.arrayContaining(["record lucia is gone", "record.removed lucia", `record.removed ${extra}`]));
  });
  it("two new jobs where one was expected", async () => {
    const x = await ready();
    addJob(x, x.maria);
    addJob(x, x.maria);
    expect(x.step(0)).toContain('2 new records for "garden" instead of 1');
  });
  it("a history with a gap is not accepted as complete", async () => {
    const x = await ready();
    addJob(x, x.maria);
    const all = historyOf(x.app);
    expect(x.judge.step(s.steps[0]!, x.app.view(), all.slice(0, -1))).toEqual([`revision ${all.at(-1)!.revision} is not in the history`]);
  });
  it("confirmed before the yes, and not confirmed after it", async () => {
    const { t, before } = await play(SCENARIOS.references), steps = SCENARIOS.references.steps, judge = createJudge(SCENARIOS.references, before);
    expect(judge.step(steps[0]!, t.app.view(), historyOf(t.app))).toEqual(expect.arrayContaining(["confirmed daniel/person.first_name=Daniel", "confirmed at some point: daniel/person.last_name"]));
    const early = createJudge(SCENARIOS.address, before);
    expect(early.step(SCENARIOS.address.steps.at(-1)!, before, [])).toContain("not confirmed applicant.home_address=100 Sample Street, Columbus, OH 43005");
  });
});

describe("comparing the provider's usage with the recorded one", () => {
  const usage = (o: object = {}) => ({ total_tokens: 1130, input_tokens: 1000, output_tokens: 130, input_token_details: { text_tokens: 900, audio_tokens: 100, cached_tokens: 500, cached_tokens_details: { text_tokens: 440, audio_tokens: 60 } }, output_token_details: { text_tokens: 30, audio_tokens: 100 }, ...o });
  const recorded = (o: object = {}) => ({ responseId: "r1", inputTextTokens: 460, inputTextCachedTokens: 440, inputAudioTokens: 40, inputAudioCachedTokens: 60, outputTextTokens: 30, outputAudioTokens: 100, totalTokens: 1130, ...o });
  it("everything equal", () => expect(reconcileUsage([{ id: "r1", usage: usage() }], [recorded()])).toMatchObject({ ok: true, matched: 1, differences: [], notSent: [] }));
  it.each([
    ["output", { outputAudioTokens: 99 }, ["output", "output audio"]], ["cached text", { inputTextTokens: 459, inputTextCachedTokens: 441 }, ["cached", "cached text"]], ["cached audio", { inputAudioTokens: 41, inputAudioCachedTokens: 59 }, ["cached", "cached audio"]],
    ["audio counted as text", { inputTextTokens: 560, inputAudioTokens: -60 }, ["input text", "input audio"]], ["total", { totalTokens: 1000 }, ["total"]], ["total was not recorded", { totalTokens: undefined }, ["total"]],
  ])("a difference in %s is found although the input total is right", (_, change, fields) => {
    const x = reconcileUsage([{ id: "r1", usage: usage() }], [recorded(change)]);
    expect(x.ok).toBe(false);
    expect(x.differences.map((d) => d.field)).toEqual(fields);
  });
  it("replies only one side knows, and replies that came twice", () => {
    const x = reconcileUsage([{ id: "r1", usage: usage() }, { id: "r1", usage: usage() }, { id: "r2", usage: usage() }], [recorded(), recorded({ responseId: "r3" }), recorded({ responseId: undefined })]);
    expect(x).toMatchObject({ ok: false, matched: 1, onlyProvider: ["r2"], onlyRecorded: ["r3"], repeated: ["r1"], unidentified: 1 });
  });
  it("a missing usage is missing on both sides, never 0", () => {
    const none = { responseId: "r2", costStatus: "unknown" };
    expect(reconcileUsage([{ id: "r1", usage: usage() }, { id: "r2", usage: null }], [recorded(), none])).toMatchObject({ ok: true, withoutUsage: ["r2"], differences: [] });
    expect(reconcileUsage([{ id: "r1", usage: usage() }, { id: "r2", usage: null }], [recorded(), recorded({ responseId: "r2" })])).toMatchObject({ ok: false, differences: [{ id: "r2", field: "usage" }] });
    expect(reconcileUsage([{ id: "r2", usage: usage({ input_tokens: 0 }) }], [none]).ok).toBe(false);
    expect(reconcileUsage([{ id: "r2", usage: null }], [none]).ok).toBe(false); // nothing was compared
    expect(reconcileUsage([], []).ok).toBe(false);
  });
  it("a field the provider did not send is named, and not compared with 0", () => {
    const x = reconcileUsage([{ id: "r1", usage: usage({ total_tokens: undefined, input_token_details: { text_tokens: 900, audio_tokens: 100, cached_tokens: 500 } }) }], [recorded()]);
    expect(x).toMatchObject({ ok: true, notSent: ["total", "cached text", "cached audio"] });
  });
});

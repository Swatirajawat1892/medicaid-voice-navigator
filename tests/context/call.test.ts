import { describe, expect, it } from "vitest";
import { confirmationPlan } from "@forms/ohio-medicaid/2025-11/confirmation";
import { syntheticHousehold } from "@forms/ohio-medicaid/2025-11/synthetic-application";
import { memoryApplication } from "../voice/talk";
import { type SimulatedCall, simulatedCall, talkThrough } from "./simulated-call";

/** TASK-COST-002. Whole calls through the real controller. The provider is MOCKED; this is not a live test. SYNTHETIC data. */
const fallbacks = (t: SimulatedCall) => t.timeline("context_selected").filter((e) => e.status === "whole").map((e) => e.reason);
async function started(o: Parameters<typeof simulatedCall>[0] = {}) {
  const t = await simulatedCall({ context: "bounded", ...o });
  await t.replies(t.line());
  return t;
}

describe("what is sent to the provider", () => {
  it("only references to the items that matter, and the rest of the request as before", async () => {
    const t = await started();
    const item = await t.says("I'm helping someone.");
    expect(t.last().refs).toEqual([item]);
    expect(t.last().toolChoice).toMatchObject({ name: "propose_answer" });
    const create = t.sent.filter((e) => e.type === "response.create").at(-1)!.response as { input: unknown[]; conversation?: string };
    expect(create.input).toEqual([{ type: "item_reference", id: item }]);
    expect(create.conversation).toBeUndefined(); // the reply still belongs to the conversation, for a later fallback
  });
  it("a tool call and its result are sent together, after the words they belong to", async () => {
    const { scenario } = syntheticHousehold();
    const t = await started({ app: memoryApplication(scenario.state) });
    const item = await t.says("Change the birthday.");
    const key = /- (\S+\/person\.date_of_birth): /.exec(t.last().instructions)![1]!;
    await t.replies(null, { tool: ["correct_answer", { question: key, value: "1990-01-01" }] });
    const sees = t.last().sees;
    expect(sees.map((i) => i.kind)).toEqual(["user", "call", "output"]);
    expect(sees[0]!.id).toBe(item);
    expect(sees[1]!.callId).toBe(sees[2]!.callId);
    expect(sees.every((i) => i.id.length <= 32)).toBe(true); // the provider's limit
  });
  it("rejected noise and removed numbers are never referenced", async () => {
    const t = await started();
    await t.says("", 0.9);
    await t.replies(t.line()).catch(() => undefined);
    const secret = await t.says("123 45 6789.");
    await t.replies(t.line());
    await t.says("What does that mean?");
    expect(t.items.some((i) => i.id === secret)).toBe(false);
    expect(t.last().refs).not.toContain(secret);
    expect(fallbacks(t)).toEqual([]);
  });
});

describe("when the selection is not possible", () => {
  it("the provider refuses it: the same reply once more with the whole conversation", async () => {
    let refusals = 0;
    const t = await started({ refuse: () => refusals++ === 0 });
    await t.says("I'm helping someone.");
    expect(refusals).toBe(1);
    expect(t.last().refs).toBeUndefined();
    expect(fallbacks(t)).toEqual(["provider_rejected"]);
    await t.replies(null, { tool: ["propose_answer", { value: "helper" }] });
    await t.confirm();
    expect(t.app.answer("parties.respondent_role").confirmed?.value).toBe("helper");
  });
  it("refused twice: the rest of the call uses the whole conversation, without trying again each time", async () => {
    let refusals = 0;
    const t = await started({ refuse: (refs) => refs.length > 0 && ++refusals > 0 });
    for (let i = 0; i < 4; i++) { await t.says("What does that mean?"); await t.replies(t.line()); }
    expect(refusals).toBe(2);
    expect(fallbacks(t)).toEqual(["provider_rejected", "provider_rejected", "switched_off", "switched_off"]);
  });
  it("a refused request is not repeated over the user's own words, which then get their own reply", async () => {
    const t = await started();
    await t.says("I'm helping someone.");
    const { eventId } = t.last(), before = t.requests.length;
    // The user goes on before the provider's answer arrives.
    await t.ev({ type: "input_audio_buffer.speech_started", audio_start_ms: 90_000 });
    await t.ev({ type: "error", error: { code: "item_not_found", event_id: eventId } });
    expect(t.requests).toHaveLength(before);
    expect(t.timeline("response_withheld")).toHaveLength(1);
    const item = await t.says("My mother.");
    expect(t.requests).toHaveLength(before + 1);
    expect(t.last().refs).toContain(item);
    expect(t.last().sees.filter((i) => i.kind === "user")).toHaveLength(2); // both parts of what was said
  });
  it("other errors are not answered with a larger request", async () => {
    const t = await started();
    await t.says("I'm helping someone.");
    const before = t.requests.length;
    await t.ev({ type: "error", error: { code: "rate_limit_exceeded", event_id: t.last().eventId } });
    expect(t.requests).toHaveLength(before);
    expect(fallbacks(t)).toEqual([]);
  });
  it("a tool result whose item is unknown: the whole conversation instead of half a pair", async () => {
    const { scenario } = syntheticHousehold();
    const t = await started({ app: memoryApplication(scenario.state) });
    await t.says("Change the birthday.");
    const key = /- (\S+\/person\.date_of_birth): /.exec(t.last().instructions)![1]!;
    await t.replies(null, { tool: ["correct_answer", { question: key, value: "1990-01-01" }], ids: false });
    expect(t.last().refs).toBeUndefined();
    expect(fallbacks(t)).toEqual(["tool_item_unavailable"]);
  });
});

/** Members, a job and corrections, over more than 100 turns. The same caller in both modes. */
const SCRIPT = {
  turns: 130, members: ["son", "daughter", "husband"],
  yes: ["parties.contact_is_person_1", "parties.respondent_role=contact_person", "person.wants_health_coverage", "person.is_us_citizen_or_national", "person.plans_to_file_taxes", "person.claims_dependents", "person.in_school", "applicant.mailing_address_differs", "applicant.wants_email", "income.employment_statuses=employed", "income.varies_month_to_month", "coverage.anyone_enrolled"],
  extra: { 40: { say: "What does that mean?" }, 60: { say: "Actually, that last one is wrong." }, 90: { say: "Same as before." } },
} as const;
const long = async (context: "full" | "bounded", o: Parameters<typeof simulatedCall>[0] = {}) => {
  const t = await simulatedCall({ context, plan: confirmationPlan, ...o });
  await talkThrough(t, SCRIPT);
  return t;
};
const input = (t: SimulatedCall) => t.requests.map((r) => r.inputText + r.inputAudio);

describe("a call of more than 100 turns", () => {
  it("saves exactly the same answers, by the same commands, in both modes", async () => {
    const [a, b] = [await long("full"), await long("bounded")];
    expect(a.userTurns).toBeGreaterThanOrEqual(100);
    expect(b.userTurns).toBe(a.userTurns);
    const shape = (t: SimulatedCall) => t.app.s.commands.map((c) => ({ ...c, ...("candidateId" in c ? { candidateId: "x" } : {}) }));
    expect(shape(b)).toEqual(shape(a));
    expect(b.app.s.commands.filter((c) => c.type === "confirm").length).toBeGreaterThan(20);
    expect(b.requests.map((r) => r.toolChoice)).toEqual(a.requests.map((r) => r.toolChoice));
    const kinds = (t: SimulatedCall) => t.events.filter((e) => ["confirmation", "grounding", "group", "command"].includes(e.kind)).map((e) => [e.kind, e.code, e.status]);
    expect(kinds(b)).toEqual(kinds(a));
  });
  it("does not grow: late replies are as small as early ones", async () => {
    const t = await long("bounded");
    const tools = t.requests.filter((r) => r.toolChoice !== "none" && r.refs !== undefined);
    const size = (rs: typeof tools) => Math.max(...rs.map((r) => r.inputText + r.inputAudio));
    expect(tools.length).toBeGreaterThan(20);
    expect(size(tools)).toBeLessThan(2500);
    expect(size(tools.slice(-10))).toBeLessThan(size(tools.slice(0, 10)) + 800);
    expect(Math.max(...tools.map((r) => r.sees.length))).toBeLessThanOrEqual(6);
  });
  it("the whole conversation does grow, which the simulation must show to be of any use", async () => {
    const t = await long("full");
    const tools = t.requests.filter((r) => r.toolChoice !== "none");
    expect(input(t).length).toBeGreaterThan(100);
    expect(tools.at(-1)!.inputText).toBeGreaterThan(tools[0]!.inputText * 3);
  });
  it("every reply with the whole conversation has a reason", async () => {
    const t = await long("bounded");
    const whole = t.requests.filter((r) => r.refs === undefined).length;
    expect(fallbacks(t)).toHaveLength(whole);
    expect(whole).toBeLessThanOrEqual(3);
  });
  it("a second call resumes the application with nothing from the first", async () => {
    const first = await long("bounded");
    const second = await simulatedCall({ context: "bounded", app: first.app, plan: confirmationPlan, binding: "second" });
    expect(second.last().refs).toEqual([]);
    expect(second.last().instructions).toContain("welcome back");
    await second.replies(second.line());
    const item = await second.says("What does that mean?");
    expect(second.last().refs).toContain(item);
    expect(second.last().refs!.length).toBeLessThanOrEqual(2);
  });
});

describe("rollback", () => {
  it("\"full\" and no setting send the same, byte for byte", async () => {
    const run = async (context?: "full") => { const t = await simulatedCall({ ...(context ? { context } : {}), plan: confirmationPlan }); await talkThrough(t, { ...SCRIPT, turns: 40 }); return JSON.stringify(t.sent); };
    expect(await run("full")).toBe(await run());
    expect(await run()).not.toContain("item_reference");
  });
});

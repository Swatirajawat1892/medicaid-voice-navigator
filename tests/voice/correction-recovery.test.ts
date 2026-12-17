import { describe, expect, it } from "vitest";
import { confirmationPlan } from "@forms/ohio-medicaid/2025-11/confirmation";
import { syntheticHousehold } from "@forms/ohio-medicaid/2025-11/synthetic-application";
import { CONTEXT_MODES } from "@/core/voice/selection";
import { simulatedCall } from "../context/simulated-call";
import { memoryApplication, talk } from "./talk";

/**
 * TASK-REL-001. A wish to change an answer survives a tool call that was refused, malformed or never made.
 * The provider is MOCKED: the script plays the model, also with its mistakes. SYNTHETIC data.
 */
const family = () => { const { scenario, ids } = syntheticHousehold(); return { app: memoryApplication(scenario.state), ids }; };
type Talk = Awaited<ReturnType<typeof talk>>;
type App = ReturnType<typeof memoryApplication>;
/** Everything else is set aside, so that `wanted` is the open question. */
function only(app: App, wanted: (key: string) => boolean) {
  for (let i = 0; i < 300; i++) {
    const s = app.view().steps.find((x) => !wanted("key" in x ? x.key : x.groupId));
    if (!s) return;
    if (!("key" in s)) app.onScreen({ type: "set_collection", groupId: s.groupId, status: "deferred" });
    else {
      const at = s.key.indexOf("/"), address = at < 0 ? { fieldId: s.key, recordId: null } : { recordId: s.key.slice(0, at), fieldId: s.key.slice(at + 1) };
      app.onScreen(s.kind === "review" ? { type: "reaffirm", address } : { type: "set_aside", address, as: "deferred" });
    }
  }
}
const CHANGE = "I need to change my pay at Sample Bakery. It's 900 dollars before taxes.";
const PAY = "employment.gross_pay";
/** Mini's arguments were not recorded, only that they did not fit. These are the ways in which they can. */
const MALFORMED: [string, (key: string) => unknown][] = [
  ["no value", (question) => ({ question })], ["no question", () => ({ value: "900" })], ["an empty value", (question) => ({ question, value: "" })], ["null", (question) => ({ question, value: null })],
  ["an additional field", (question) => ({ question, value: "900", basis: "gross" })], ["a nested value", (question) => ({ question, value: { amount: { usd: 900 } } })], ["a question in words", () => ({ question: "pay at Sample Bakery", value: "900" })], ["no object", () => "900"],
];

describe.each(CONTEXT_MODES)("the failed call of 2026-12-17 (Mini, correction), context: %s", (context) => {
  it.each(MALFORMED)("correct_answer with %s: the caller hears it, and the same sentences now lead to the right pay", async (_, args) => {
    const { app, ids } = family();
    only(app, (k) => k === "employment");
    const t = await simulatedCall({ context, plan: confirmationPlan, app });
    const pay = () => app.answer(PAY, ids.job1);
    await t.replies(t.line());
    await t.says("Yes, I have another job.");
    await t.replies(null, { tool: ["add_record", { list: "employment", person: "Maria" }] });
    await t.replies(t.line());
    const garden = app.view().sections.flatMap((s) => s.groups).find((g) => g.groupId === "employment")!.records.at(-1)!.recordId;
    await t.says("I work at Green Garden.");
    await t.replies(null, { tool: ["propose_answer", { value: "Green Garden" }] });
    await t.replies(t.line());
    await t.says("Yes, that's correct.");
    expect(t.conversation.snapshot().key).toBe(`${garden}/employment.employer_address`);
    await t.replies(t.line());

    await t.says(CHANGE);
    expect(t.last().toolChoice).toEqual({ type: "function", name: "correct_answer" });
    const { revision } = t.conversation;
    await t.replies(null, { tool: ["correct_answer", args(`${ids.job1}/${PAY}`)] });
    expect(t.conversation.revision).toBe(revision);
    // It says so, and asks about the pay at Sample Bakery. Not about Green Garden's address.
    expect(t.line()).toMatch(/change/i);
    expect(t.line()).toContain("Sample Bakery");
    expect(t.line()).toMatch(/before taxes\?/);
    expect(t.line()).not.toMatch(/address/i);
    expect(t.conversation.snapshot().key).toBe(`${ids.job1}/${PAY}`);
    await t.replies(t.line());
    // The caller of that call went on with their script.
    await t.says("No, that's not right.");
    if (t.last().toolChoice !== "none") await t.replies(null, { tool: ["propose_answer", { value: "900 dollars before taxes" }] });
    await t.replies(t.line());
    await t.says("900 dollars before taxes.");
    await t.replies(null, { tool: ["propose_answer", { value: "900" }] });
    expect(pay()).toMatchObject({ confirmed: { value: { cents: 85000 } }, candidate: { value: { cents: 90000, basis: "gross" } } });
    expect(t.line()).toBe("I have for Sample Bakery: $900 before taxes. Is that right?");
    await t.replies(t.line());
    await t.says("Yes, that's correct.");
    expect(pay()).toMatchObject({ confirmed: { value: { cents: 90000 } }, candidate: null });
    // Afterwards the open question comes back, with nothing in it.
    expect(t.conversation.snapshot().key).toBe(`${garden}/employment.employer_address`);
    expect(app.answer("employment.employer_address", garden).status).toBe("unanswered");
    expect(t.events.filter((e) => e.kind === "structured")).toEqual([]);
    expect(app.answer("employment.employer_name", garden).confirmed?.value).toBe("Green Garden");
    expect(t.timeline("context_selected").filter((e) => e.status === "whole")).toEqual([]);
  });
  it("the sentence about the pay is not read as a part of the open address, whatever the model makes of it", async () => {
    const { app, ids } = family();
    const garden = app.onScreen({ type: "add_record", groupId: "employment", parentId: ids.maria }).recordId!;
    only(app, (k) => k === `${garden}/employment.employer_address`);
    const t = await talk(app, undefined, { context });
    t.speaks();
    await t.says(CHANGE);
    await t.calls("correct_answer", { question: "pay" });
    // Even if the assistant had gone back to the address.
    await t.calls("propose_answer", { value: { line1: "900 dollars before taxes", city: "Sample Bakery" } });
    expect(app.answer("employment.employer_address", garden).candidate).toBeNull();
    expect(t.events.filter((e) => e.accepted)).toEqual([]);
  });
});

describe("a wish to change something is kept", () => {
  /** A family where the open question is whether Lucia served in the military. */
  async function during(open = "person.served_in_military") {
    const f = family();
    only(f.app, (k) => k === `${f.ids.lucia}/${open}`);
    const t = await talk(f.app);
    t.speaks();
    return { ...f, t, openKey: `${f.ids.lucia}/${open}` };
  }
  const bad = (t: Talk) => t.calls("correct_answer", { question: "x" });

  it("unreadable arguments", async () => {
    const { t, ids } = await during();
    await t.says(CHANGE);
    expect(await t.c.execute({ callId: "raw", name: "correct_answer", rawArguments: "{\"question\": \"job", turns: t.turns, stale: false })).toMatchObject({ code: "INVALID_ARGUMENTS" });
    await t.calls("get_current_question", {}); // only to prepare the next reply
    expect(t.c.snapshot().key).toBe(`${ids.job1}/${PAY}`);
  });
  it("in the middle of answers that are confirmed together: the change first, then the group goes on", async () => {
    for (const broken of [true, false]) {
      const { app, ids } = family();
      const garden = app.onScreen({ type: "add_record", groupId: "employment", parentId: ids.maria }).recordId!, at = (f: string) => ({ fieldId: `employment.${f}`, recordId: garden });
      app.onScreen({ type: "confirm", address: at("employer_name"), candidateId: app.onScreen({ type: "propose", address: at("employer_name"), raw: "Green Garden" }).candidateId! });
      only(app, (k) => k.startsWith(`${garden}/employment.gross_pay`) || k.startsWith(`${garden}/employment.pay_frequency`));
      const t = await talk(app, confirmationPlan);
      t.speaks();
      await t.says("1200 dollars before taxes.");
      await t.calls("propose_answer", { value: "1200" });
      expect(t.c.snapshot().key).toBe(`${garden}/employment.pay_frequency`);
      t.speaks();
      await t.says(CHANGE);
      if (broken) {
        await bad(t);
        expect(t.c.snapshot()).toMatchObject({ kind: "answer", key: `${ids.job1}/${PAY}` });
        t.speaks();
        await t.says("900 dollars before taxes.");
        await t.calls("propose_answer", { value: "900" });
      } else await t.calls("correct_answer", { question: `${ids.job1}/${PAY}`, value: "900" });
      expect(t.line()).toBe("I have for Sample Bakery: $900 before taxes. Is that right?");
      t.speaks();
      await t.says("Yes.");
      expect(app.answer(PAY, ids.job1).confirmed?.value).toMatchObject({ cents: 90000 });
      expect(app.answer(PAY, garden)).toMatchObject({ confirmed: null, candidate: { value: { cents: 120000 } } });
      expect(t.c.snapshot().key).toBe(`${garden}/employment.pay_frequency`);
      t.speaks();
      await t.says("Every two weeks.");
      await t.calls("propose_answer", { value: "biweekly" });
      t.speaks();
      await t.says("Yes.");
      expect(app.answer(PAY, garden).confirmed?.value).toMatchObject({ cents: 120000 });
    }
  });
  it("a reference that is no confirmed answer, and another tool than the one asked for", async () => {
    for (const [tool, args] of [["correct_answer", { question: "job_9999/employment.gross_pay", value: "900" }], ["propose_answer", { value: "no" }], ["defer_question", { as: "later" }]] as const) {
      const { t, ids, openKey } = await during();
      const { revision } = t.c;
      await t.says(CHANGE);
      expect((await t.calls(tool, args)).ok, tool).toBe(false);
      expect(t.c.revision, tool).toBe(revision);
      expect(t.c.snapshot().key, tool).toBe(`${ids.job1}/${PAY}`);
      expect(t.now(), tool).toMatch(/change/i);
      expect(t.app.answer("person.served_in_military", openKey.split("/")[0]!).status).not.toBe("answered");
    }
  });
  it("no tool call at all: the repeated reply is about the change", async () => {
    const { t, ids } = await during();
    await t.says(CHANGE);
    t.speaks({ text: "Okay." });
    expect(await t.recovers()).toBe(true);
    expect(t.c.snapshot().key).toBe(`${ids.job1}/${PAY}`);
  });
  it("the change is confirmed like any other: read back, a clear yes, and the old value until then", async () => {
    const { t, ids, app, openKey } = await during();
    await t.says(CHANGE);
    await bad(t);
    t.speaks();
    await t.says("900 dollars before taxes.");
    await t.calls("propose_answer", { value: "900" });
    expect(app.answer(PAY, ids.job1)).toMatchObject({ confirmed: { value: { cents: 85000 } }, candidate: { value: { cents: 90000 } } });
    await t.says("Yes."); // before the read-back
    expect(app.answer(PAY, ids.job1).confirmed?.value).toMatchObject({ cents: 85000 });
    t.speaks();
    await t.says("Yes.");
    expect(app.answer(PAY, ids.job1).confirmed?.value).toMatchObject({ cents: 90000 });
    expect(t.c.snapshot().key).toBe(openKey);
  });
  it("the model cannot use the recovery to record what was not said", async () => {
    const { t, ids, app } = await during();
    await t.says(CHANGE);
    await bad(t);
    t.speaks();
    await t.says("900 dollars before taxes.");
    expect(await t.calls("propose_answer", { value: "9000" })).toMatchObject({ ok: false });
    expect(app.answer(PAY, ids.job1).candidate).toBeNull();
  });
  it("two jobs: it asks which one, and the short answer completes the wish", async () => {
    for (const first of [bad, (t: Talk) => t.calls("correct_answer", { question: `${syntheticHousehold().ids.job1}/${PAY}`, value: "900" })]) {
      const { t, ids, openKey } = await during();
      await t.says("I want to change my pay.");
      await first(t);
      expect(t.now()).toMatch(/Sample Bakery or Example Library/);
      t.speaks({ text: "Which one is meant: Sample Bakery or Example Library?" });
      await t.says("Sample Bakery.");
      expect(t.reply.toolChoice).toEqual({ type: "function", name: "correct_answer" });
      expect(t.reply.instructions).toContain(`${ids.job1}/${PAY}`);
      expect(await t.calls("correct_answer", { question: `${ids.job2}/${PAY}`, value: "900" })).toMatchObject({ code: "PERSON_UNCLEAR" });
      t.speaks({ text: "Which one is meant: Sample Bakery or Example Library?" });
      await t.says("At Sample Bakery.");
      expect(await t.calls("correct_answer", { question: `${ids.job1}/${PAY}`, value: "900" })).toMatchObject({ ok: true });
      expect(t.c.snapshot().key).toBe(`${ids.job1}/${PAY}`);
      expect(t.c.snapshot().key).not.toBe(openKey);
    }
  });
  it("whose answer: \"Daniel's\" after \"change the birthday\"", async () => {
    for (const right of [true, false]) {
      const { t, ids } = await during();
      await t.says("Change the birthday.");
      await bad(t);
      expect(t.now()).toMatch(/whose/i);
      t.speaks({ text: "Whose answer should change: Maria, Daniel or Lucia?" });
      await t.says("Daniel's.");
      if (right) {
        await bad(t);
        expect(t.c.snapshot().key).toBe(`${ids.daniel}/person.date_of_birth`);
      } else expect(await t.calls("correct_answer", { question: `${ids.lucia}/person.date_of_birth`, value: "1986-07-03" })).toMatchObject({ code: "PERSON_UNCLEAR" });
    }
  });
  it("a yes or no to \"which one?\" does not answer the open question, and it can be called off", async () => {
    const { t, app, ids, openKey } = await during();
    await t.says("I want to change my pay.");
    await bad(t);
    t.speaks({ text: "Which one is meant: Sample Bakery or Example Library?" });
    await t.says("Yes.");
    expect(app.answer("person.served_in_military", ids.lucia).candidate).toBeNull();
    expect(t.now()).toMatch(/Sample Bakery or Example Library/);
    t.speaks({ text: "Which one is meant: Sample Bakery or Example Library?" });
    await t.says("Never mind.");
    expect(t.now()).toMatch(/nothing was changed/i);
    expect(t.c.snapshot().key).toBe(openKey);
    t.speaks();
    await t.says("No.");
    expect(app.answer("person.served_in_military", ids.lucia).candidate?.value).toBe(false);
  });
  it("\"never mind\" at the question for the new value keeps the confirmed answer", async () => {
    const { t, app, ids, openKey } = await during();
    await t.says(CHANGE);
    await bad(t);
    t.speaks();
    await t.says("Never mind, leave it.");
    expect(app.answer(PAY, ids.job1)).toMatchObject({ confirmed: { value: { cents: 85000 } }, candidate: null });
    expect(t.c.snapshot().key).toBe(openKey);
  });
  it("it ends: after three failures the caller is told to use the screen", async () => {
    const { t, openKey } = await during();
    for (let i = 0; i < 2; i++) {
      await t.says(CHANGE);
      await bad(t);
      t.speaks();
    }
    await t.says(CHANGE);
    await bad(t);
    expect(t.now()).toMatch(/on screen/);
    expect(t.c.snapshot().key).toBe(openKey);
  });
  it("words that were heard badly choose no answer, but the question is about the change", async () => {
    const { t, openKey } = await during();
    await t.says("Change my pay at Sample Bakery to 900 dollars before taxes.", { Sample: 0.05 });
    expect(await t.calls("correct_answer", { question: `${syntheticHousehold().ids.job1}/${PAY}`, value: "900" })).toMatchObject({ code: "TRANSCRIPT_UNCERTAIN" });
    expect(t.line()).toBe("Sorry, I didn't catch that clearly. Could you say that again?");
    expect(t.c.snapshot().key).toBe(openKey);
  });
  it("a malformed answer to the open question is explained too, and the question stays", async () => {
    const { t, openKey } = await during();
    await t.says("What does that mean?");
    await t.calls("propose_answer", { answer: "no" });
    expect(t.line()).toMatch(/^Sorry/);
    expect(t.c.snapshot().key).toBe(openKey);
  });
  it("records how the arguments failed, without their content", async () => {
    const { t } = await during();
    await t.says(CHANGE);
    await t.calls("correct_answer", { question: "Sample Bakery", value: null, secret: "x" });
    const e = t.events.find((x) => x.kind === "tool_arguments");
    expect(e).toMatchObject({ code: "correct_answer", parts: "question:wrong_format value:missing other:not_allowed" });
    expect(JSON.stringify(e)).not.toMatch(/Bakery|secret/);
  });
});

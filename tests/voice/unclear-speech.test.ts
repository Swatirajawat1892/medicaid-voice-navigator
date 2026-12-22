import { describe, expect, it } from "vitest";
import { syntheticHousehold } from "@forms/ohio-medicaid/2025-11/synthetic-application";
import { CONTEXT_MODES } from "@/core/voice/selection";
import { simulatedCall, type SimulatedCall } from "../context/simulated-call";
import { memoryApplication } from "./talk";

/**
 * TASK-REL-002. Speech that was meant for the assistant but not understood is answered, also the second time; noise is not.
 * The provider is MOCKED, the input gate, controller and conversation are real. SYNTHETIC data.
 */
type App = ReturnType<typeof memoryApplication>;
const addressOf = (key: string) => { const i = key.indexOf("/"); return i < 0 ? { fieldId: key, recordId: null } : { recordId: key.slice(0, i), fieldId: key.slice(i + 1) }; };
/** Everything else is left for later, so that `key` is the open question. */
function only(app: App, key: string) {
  for (let i = 0; i < 300; i++) {
    const s = app.view().steps.find((x) => !("key" in x && x.key === key));
    if (!s) return;
    app.onScreen("key" in s ? (s.kind === "review" ? { type: "reaffirm", address: addressOf(s.key) } : { type: "set_aside", address: addressOf(s.key), as: "deferred" }) : { type: "set_collection", groupId: s.groupId, status: "deferred" });
  }
}
/** As in the spelling scenario: a helper, and the applicant's first name is asked. */
function helper() {
  const app = memoryApplication();
  const put = (k: string, raw: unknown) => app.onScreen({ type: "confirm", address: addressOf(k), candidateId: app.onScreen({ type: "propose", address: addressOf(k), raw }).candidateId! });
  put("parties.respondent_role", "helper");
  put("parties.contact_is_person_1", false);
  only(app, "applicant.first_name");
  return app;
}
const FIRST_NAME = "applicant.first_name";
const replies = (t: SimulatedCall) => t.timeline("response_requested").length;
const decided = (t: SimulatedCall) => t.timeline("turn_decided").at(-1)!;
/** Letters as the transcriber heard them in the failed call: below 0.2, the limit for "low confidence", and above 0.01. */
const UNSURE = 0.1;
const letters = (s: string) => Object.fromEntries(s.split(/[ ,.]+/).filter((x) => x.length === 1).map((x) => [x, UNSURE]));

describe.each(CONTEXT_MODES)("the failed spelling call of 2026-12-22, replayed (context: %s)", (context) => {
  async function upToTheSpelling() {
    const app = helper(), t = await simulatedCall({ context, app });
    await t.replies(t.line());
    await t.says("Emily.");
    await t.replies(null, { tool: ["propose_answer", { value: "Emily" }] });
    await t.replies(t.line());
    await t.says("No, that's not right.");
    await t.replies(t.line());
    // "Emily, E, M, I." came as two turns: the second began before the first was transcribed, and its letters were unsure.
    await t.says("Emily, E,", { next: () => t.starts() });
    await t.says("M, I.", { low: letters("M, I."), ms: 2924 });
    return { app, t };
  }
  it("the second unclear turn, \"L, Y.\", is answered: the caller is never left in silence", async () => {
    const { app, t } = await upToTheSpelling();
    expect(decided(t)).toMatchObject({ status: "clarify" });
    await t.replies(t.line());
    const before = replies(t);
    await t.says("L, Y.", { low: letters("L, Y."), ms: 2252 });
    expect(decided(t).reason).not.toMatch(/clarify_limit/);
    expect(replies(t)).toBe(before + 1);
    expect(t.line()).toMatch(/still/i);
    expect(t.line()).toMatch(/on screen|spell/i);
    // Nothing was guessed from unsure letters.
    expect(app.answer("applicant.first_name")).toMatchObject({ candidate: null, confirmed: null });
  });
  it("then the whole spelling, heard clearly, is proposed and read back letter by letter", async () => {
    const { app, t } = await upToTheSpelling();
    await t.replies(t.line());
    await t.says("L, Y.", { low: letters("L, Y."), ms: 2252 });
    await t.replies(t.line());
    await t.says("Emily, E, M, I, L, Y.");
    if (t.last().toolChoice !== "none") await t.replies(null, { tool: ["propose_answer", { value: "Emily" }] });
    expect(app.answer("applicant.first_name").candidate?.value).toBe("Emily");
    expect(t.line()).toContain("E-M-I-L-Y");
  });
});

describe("spelling with pauses", () => {
  it("a spelling in three turns, each clear, is one name; no letter is added", async () => {
    const app = helper(), t = await simulatedCall({ app });
    await t.replies(t.line());
    await t.says("Emily, E,", { next: () => t.starts() });
    await t.says("M, I,", { next: () => t.starts() });
    await t.says("L, Y.");
    await t.replies(null, { tool: ["propose_answer", { value: "Emily" }] });
    expect(app.answer("applicant.first_name").candidate?.value).toBe("Emily");
  });
  it("a spelling that stops early is not completed by guessing", async () => {
    const app = helper(), t = await simulatedCall({ app });
    await t.replies(t.line());
    await t.says("Emily, E,", { next: () => t.starts() });
    await t.says("M, I.");
    await t.replies(null, { tool: ["propose_answer", { value: "Emily" }] });
    expect(app.answer("applicant.first_name").candidate).toBeNull();
    expect(t.now()).toMatch(/spell|letter/i);
  });
  it("unsure letters of a spelling are asked for, not taken", async () => {
    const app = helper(), t = await simulatedCall({ app });
    await t.replies(t.line());
    await t.says("E, M, I, L, Y.", { low: { L: UNSURE } });
    if (t.last().toolChoice !== "none") await t.replies(null, { tool: ["propose_answer", { value: "Emily" }] });
    expect(app.answer("applicant.first_name").candidate).toBeNull();
    expect(t.line()).not.toBe("");
  });
});

describe("repeated unclear speech", () => {
  async function asked() {
    const app = helper(), t = await simulatedCall({ app });
    await t.replies(t.line());
    return { app, t };
  }
  it("is answered three times, the second and third time with the screen offered; then the assistant waits", async () => {
    const { t } = await asked(), lines: string[] = [];
    for (let i = 0; i < 3; i++) {
      await t.says("Emily.", { p: UNSURE });
      expect(decided(t), `attempt ${i + 1}`).toMatchObject({ status: "clarify" });
      lines.push(t.line());
      await t.replies(t.line());
    }
    // The question was heard to the end: the first time a short request is enough (manual call of 2026-12-22).
    expect(lines[0]).toBe("Sorry, I didn't catch that. Could you say that again?");
    expect(lines[1]).toMatch(/still/i);
    expect(lines[1]).toMatch(/screen/);
    expect(lines[2]).toMatch(/screen/);
    for (const l of lines.slice(1)) expect(l).toMatch(/first name/i); // then the same question, every time
    const before = replies(t);
    await t.says("Emily.", { p: UNSURE });
    expect(decided(t)).toMatchObject({ status: "rejected", reason: "clarify_limit:low_confidence" });
    expect(replies(t)).toBe(before);
  });
  it("starts again after a turn that was understood", async () => {
    const { t } = await asked();
    for (let i = 0; i < 3; i++) { await t.says("Emily.", { p: UNSURE }); await t.replies(t.line()); }
    await t.says("What do you need?");
    await t.replies(t.line());
    await t.says("Emily.", { p: UNSURE });
    expect(decided(t)).toMatchObject({ status: "clarify" });
    expect(t.line()).toMatch(/^Sorry, I didn't catch that\./);
  });
});

describe("what is not speech for the assistant", () => {
  async function afterOneClarification() {
    const app = helper(), t = await simulatedCall({ app });
    await t.replies(t.line());
    await t.says("Emily.", { p: UNSURE });
    await t.replies(t.line());
    return { app, t, before: replies(t) };
  }
  it.each([
    ["background conversation", "Did you remember to call your sister about the dinner on Sunday evening?", { p: 0.05, ms: 4200 }],
    ["television", "And now the weather for the weekend, with showers moving in from the west by Saturday night.", { p: 0.08, ms: 6500 }],
    ["a cough", "*cough*", { ms: 600 }],
    ["a cough heard as a word", "Uh.", { p: UNSURE, ms: 500 }],
    ["a click", "You.", { p: UNSURE, ms: 380 }],
    ["noise heard as a phrase", "Thank you.", { p: UNSURE, ms: 700 }],
    ["very unclear sound", "Ha ma.", { p: 0.005, ms: 900 }],
  ])("%s after a clarification gets no reply", async (_, said, o) => {
    const { t, before } = await afterOneClarification();
    await t.says(said, o);
    expect(decided(t).status).toBe("rejected");
    expect(replies(t)).toBe(before);
  });
  it("silence gets no reply", async () => {
    const { t, before } = await afterOneClarification();
    await t.c.idle();
    expect(replies(t)).toBe(before);
  });
  it("background talk as the first sound is never taken as an answer: at most one \"didn't catch that\"", async () => {
    const app = helper(), t = await simulatedCall({ app });
    await t.replies(t.line());
    await t.says("And now the weather for the weekend, with showers moving in from the west by Saturday night.", { p: 0.08, ms: 6500 });
    expect(decided(t).status).toBe("clarify");
    expect(t.last().toolChoice).toBe("none");
    await t.replies(t.line());
    await t.says("And now the weather for the weekend, with showers moving in from the west by Saturday night.", { p: 0.08, ms: 6500 });
    expect(decided(t).status).toBe("rejected");
    expect(app.answer("applicant.first_name").candidate).toBeNull();
  });
});

describe("nothing else changes", () => {
  it("an interrupted clarification: the clear words that cut it off are the answer", async () => {
    const app = helper(), t = await simulatedCall({ app });
    await t.replies(t.line());
    await t.says("Emily.", { p: UNSURE });
    await t.replies(t.line(), { heard: "cleared" });
    await t.says("Emily.");
    await t.replies(null, { tool: ["propose_answer", { value: "Emily" }] });
    expect(app.answer("applicant.first_name").candidate?.value).toBe("Emily");
  });
  it("an answer typed on screen meanwhile: the next clarification asks the next question", async () => {
    const app = helper(), t = await simulatedCall({ app });
    await t.replies(t.line());
    await t.says("Emily.", { p: UNSURE });
    await t.replies(t.line());
    const a = addressOf("applicant.first_name");
    app.onScreen({ type: "confirm", address: a, candidateId: app.onScreen({ type: "propose", address: a, raw: "Emily" }).candidateId! });
    await t.ev({ type: "application.changed" } as never).catch(() => undefined);
    await t.says("Example.", { p: UNSURE });
    expect(t.line()).not.toMatch(/first name/i);
    expect(app.answer("applicant.first_name").confirmed?.value).toBe("Emily");
  });
  it("an unclear yes after a read-back confirms nothing, the read-back is said again, and only a clear yes after it counts", async () => {
    const app = helper(), t = await simulatedCall({ app });
    await t.replies(t.line());
    await t.says("Emily, E, M, I, L, Y.");
    await t.replies(null, { tool: ["propose_answer", { value: "Emily" }] });
    await t.replies(t.line());
    for (const [n, p] of [UNSURE, UNSURE].entries()) {
      await t.says("Yes, that's correct.", { p });
      expect(app.answer("applicant.first_name").confirmed).toBeNull();
      // The read-back was heard to the end: first a short request, then the read-back again.
      if (n === 0) expect(t.line()).toBe("Sorry, I didn't catch that. Could you say that again?");
      else expect(t.line()).toContain("E-M-I-L-Y");
      await t.replies(t.line());
    }
    await t.says("Yes, that's correct.");
    expect(app.answer("applicant.first_name").confirmed?.value).toBe("Emily");
  });
  it("whose question and which change are kept: an unclear reply during a correction asks about the correction again", async () => {
    const { scenario } = syntheticHousehold(), app = memoryApplication(scenario.state), t = await simulatedCall({ app });
    await t.replies(t.line());
    const open = t.conversation.snapshot().key;
    await t.says("I want to change my pay.");
    await t.replies(null, { tool: ["correct_answer", { question: "x" }] });
    expect(t.now()).toMatch(/Sample Bakery/);
    await t.replies(t.line());
    for (let i = 0; i < 2; i++) {
      await t.says("Bakery.", { p: UNSURE });
      expect(t.now(), `attempt ${i + 1}`).toMatch(/Sample Bakery/);
      await t.replies(t.line());
    }
    expect(t.conversation.snapshot().key).toBe(open);
  });
});

describe("the limit is about one question", () => {
  async function exhausted() {
    const app = helper(), t = await simulatedCall({ app });
    await t.replies(t.line());
    for (let i = 0; i < 3; i++) { await t.says("Emily.", { p: UNSURE }); await t.replies(t.line()); }
    return { app, t };
  }
  it("after the last unclear reply the page offers the box for this question, and the line says where", async () => {
    const { t } = await exhausted();
    expect(t.conversation.snapshot().typeOnScreen).toBe(FIRST_NAME);
    expect(t.line()).toMatch(/type it on screen/);
    await t.says("Emily.", { p: UNSURE });
    expect(decided(t).status).toBe("rejected");
  });
  it("then a manual answer and a new question: the next unclear reply is the first one again", async () => {
    const { app, t } = await exhausted();
    const a = addressOf(FIRST_NAME);
    app.onScreen({ type: "confirm", address: a, candidateId: app.onScreen({ type: "propose", address: a, raw: "Emily" }).candidateId! });
    await t.c.applicationChanged();
    expect(t.conversation.snapshot()).toMatchObject({ typeOnScreen: null });
    await t.says("Example.", { p: UNSURE });
    expect(decided(t).status).toBe("clarify");
    expect(t.line()).toMatch(/^Sorry, I didn't catch that\./);
    expect(t.line()).not.toMatch(/first name/i);
  });
  it("an unrelated change on screen does not start the count again", async () => {
    const app = helper(), t = await simulatedCall({ app });
    await t.replies(t.line());
    for (let i = 0; i < 2; i++) { await t.says("Emily.", { p: UNSURE }); await t.replies(t.line()); }
    app.onScreen({ type: "propose", address: addressOf("applicant.phone"), raw: "6145550142" });
    await t.c.applicationChanged();
    await t.says("Emily.", { p: UNSURE });
    expect(t.line()).toMatch(/type it on screen at any time/);
    await t.replies(t.line());
    await t.says("Emily.", { p: UNSURE });
    expect(decided(t)).toMatchObject({ status: "rejected", reason: "clarify_limit:low_confidence" });
  });
  it("the limits for \"sounds like a reply\" are settings of the controller, not facts", async () => {
    const app = helper(), t = await simulatedCall({ app, unclear: { addressedMaxWords: 2 } });
    await t.replies(t.line());
    await t.says("Emily.", { p: UNSURE });
    await t.replies(t.line());
    await t.says("It is Emily.", { p: UNSURE });
    expect(decided(t)).toMatchObject({ status: "rejected" });
  });
});

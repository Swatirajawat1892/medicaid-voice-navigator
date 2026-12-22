import { describe, expect, it } from "vitest";
import { syntheticHousehold } from "@forms/ohio-medicaid/2025-11/synthetic-application";
import { evaluateCandidateTurn } from "@/core/transcript/turn-gate";
import { CONTEXT_MODES } from "@/core/voice/selection";
import { simulatedCall, type SimulatedCall } from "../context/simulated-call";
import { memoryApplication } from "./talk";

/**
 * TASK-REL-002, review. A name spelled one letter at a time, with pauses, is collected for one question of one person, and only
 * becomes an answer through grounding, read-back and a yes. The provider is MOCKED. SYNTHETIC data.
 */
type App = ReturnType<typeof memoryApplication>;
const addressOf = (key: string) => { const i = key.indexOf("/"); return i < 0 ? { fieldId: key, recordId: null } : { recordId: key.slice(0, i), fieldId: key.slice(i + 1) }; };
const put = (app: App, k: string, raw: unknown) => app.onScreen({ type: "confirm", address: addressOf(k), candidateId: app.onScreen({ type: "propose", address: addressOf(k), raw }).candidateId! });
function only(app: App, keep: (key: string) => boolean) {
  for (let i = 0; i < 300; i++) {
    const s = app.view().steps.find((x) => !keep("key" in x ? x.key : x.groupId));
    if (!s) return;
    app.onScreen("key" in s ? (s.kind === "review" ? { type: "reaffirm", address: addressOf(s.key) } : { type: "set_aside", address: addressOf(s.key), as: "deferred" }) : { type: "set_collection", groupId: s.groupId, status: "deferred" });
  }
}
function helper(keep: (key: string) => boolean = (k) => k === "applicant.first_name") {
  const app = memoryApplication();
  put(app, "parties.respondent_role", "helper");
  put(app, "parties.contact_is_person_1", false);
  only(app, keep);
  return app;
}
const decided = (t: SimulatedCall) => t.timeline("turn_decided").at(-1)!;
const FIRST = "applicant.first_name";
/** Says each letter as its own turn, with the reply in between. */
async function spell(t: SimulatedCall, word: string, o: { low?: Record<string, number> } = {}) {
  for (const ch of word.toUpperCase()) {
    await t.says(`${ch}.`, { ms: 600, ...(o.low?.[ch] ? { low: { [ch]: o.low[ch]! } } : {}) });
    expect(decided(t), ch).toMatchObject({ status: "accepted" });
    if (t.last().toolChoice !== "none") return;
    await t.replies(t.line());
  }
}
/** The assistant says what it was asked to, also every reply that was asked for after it, until it waits for the user. */
async function settle(t: SimulatedCall) {
  for (let n = t.requests.length, i = 0; i < 5; i++) { await t.replies(t.line()); if (t.requests.length === n) return; n = t.requests.length; }
}
async function started(app: App, context: "full" | "bounded" = "full") {
  const t = await simulatedCall({ context, app });
  await t.replies(t.line());
  return t;
}

describe.each(CONTEXT_MODES)("one letter at a time (context: %s)", (context) => {
  it("E, M, I, L, Y as five turns, then \"that's it\": read back, and saved only after a yes", async () => {
    const app = helper(), t = await started(app, context);
    await spell(t, "EMILY");
    expect(t.line()).toMatch(/E, M, I, L, Y/);
    expect(app.answer(FIRST).candidate).toBeNull();
    await t.replies(t.line());
    await t.says("That's it.");
    expect(t.last().toolChoice).toMatchObject({ name: "propose_answer" });
    await t.replies(null, { tool: ["propose_answer", { value: "Emily" }] });
    expect(app.answer(FIRST)).toMatchObject({ candidate: { value: "Emily" }, confirmed: null });
    expect(t.line()).toBe("I have Emily, spelled E-M-I-L-Y. Is that right?");
    await t.replies(t.line());
    await t.says("Yes, that's correct.");
    expect(app.answer(FIRST).confirmed?.value).toBe("Emily");
  });
  it("a longer name, eleven letters, after saying it", async () => {
    const app = helper(), t = await started(app, context);
    await t.says("Christopher.");
    await t.replies(null, { tool: ["propose_answer", { value: "Christopher" }] });
    await t.replies(t.line());
    await t.says("No, that's not right.");
    await t.replies(t.line());
    await t.says("Kristopher, K.");
    expect(t.line()).toMatch(/(?:Got it: )?K\./);
    await t.replies(t.line());
    await spell(t, "RISTOPHER");
    // Its length is known from the spoken name: the last letter completes it.
    expect(t.last().toolChoice).toMatchObject({ name: "propose_answer" });
    await t.replies(null, { tool: ["propose_answer", { value: "Kristopher" }] });
    expect(app.answer(FIRST).candidate?.value).toBe("Kristopher");
    expect(t.line()).toContain("K-R-I-S-T-O-P-H-E-R");
  });
});

describe("letters that are unsure, missing or corrected", () => {
  it("an unsure letter is asked for by its position, and nothing is proposed", async () => {
    const app = helper(), t = await started(app);
    await spell(t, "EMILY", { low: { L: 0.25 } });
    await t.replies(t.line());
    await t.says("That's it.");
    expect(t.last().toolChoice).toBe("none");
    expect(app.answer(FIRST).candidate).toBeNull();
    expect(t.line()).toBe("I'm not sure about the fourth letter. Which letter is fourth?");
  });
  it("a spelling that is shorter than the name said is not completed by guessing", async () => {
    const app = helper(), t = await started(app);
    await t.says("Emily.");
    await t.replies(null, { tool: ["propose_answer", { value: "Emily" }] });
    await t.replies(t.line());
    await t.says("No, that's not right.");
    await t.replies(t.line());
    await t.says("Emily, E,", { next: () => t.starts() });
    await t.says("M.");
    await t.replies(t.line());
    await t.says("I.");
    await t.replies(t.line());
    await t.says("That's it.");
    if (t.last().toolChoice !== "none") await t.replies(null, { tool: ["propose_answer", { value: "Emily" }] });
    expect(app.answer(FIRST).candidate).toBeNull();
    expect(t.now()).toMatch(/rest of the spelling|letter 4/);
  });
  it("\"No, N.\" replaces the letter before; \"M, sorry, N.\" as well; \"start over\" clears them", async () => {
    const app = helper(), t = await started(app);
    for (const say of ["A.", "M.", "No, N.", "A, sorry, N."]) { await t.says(say); await t.replies(t.line()); }
    expect(t.line()).toMatch(/(?:Got it: )?A, N, N\b/);
    await t.says("Start over.");
    await t.replies(t.line());
    for (const say of ["A.", "N.", "N.", "A."]) { await t.says(say); await t.replies(t.line()); }
    expect(t.line()).toMatch(/(?:Got it: )?A, N, N, A\b/);
    await t.says("That's it.");
    await t.replies(null, { tool: ["propose_answer", { value: "Anna" }] });
    expect(app.answer(FIRST).candidate?.value).toBe("Anna");
  });
  it("the model cannot propose other letters than were spelled", async () => {
    const app = helper(), t = await started(app);
    await spell(t, "ANNA");
    await t.replies(t.line());
    await t.says("That's it.");
    await t.replies(null, { tool: ["propose_answer", { value: "Anne" }] });
    expect(app.answer(FIRST).candidate?.value ?? null).not.toBe("Anne");
  });
});

describe("only while a name is being spelled", () => {
  it("\"M.\" alone is noise at other questions, and before any name question", () => {
    expect(evaluateCandidateTurn({ status: "completed", transcript: "M.", speechMs: 600 })).toMatchObject({ decision: "reject", reason: "noise_only" });
    expect(evaluateCandidateTurn({ status: "completed", transcript: "M.", speechMs: 600 }, { spelling: true })).toMatchObject({ decision: "accept" });
    expect(evaluateCandidateTurn({ status: "completed", transcript: "Mm.", speechMs: 600 }, { spelling: true })).toMatchObject({ decision: "reject", reason: "noise_only" });
    expect(evaluateCandidateTurn({ status: "completed", transcript: "Uh.", speechMs: 600 }, { spelling: true })).toMatchObject({ decision: "reject" });
  });
  it("\"M.\" during a yes/no question is rejected as noise and gets no reply", async () => {
    const { scenario, ids } = syntheticHousehold(), app = memoryApplication(scenario.state);
    only(app, (k) => k === `${ids.lucia}/person.served_in_military`);
    const t = await started(app), before = t.timeline("response_requested").length;
    await t.says("M.", { ms: 600 });
    expect(decided(t)).toMatchObject({ status: "rejected", reason: "noise_only" });
    expect(t.timeline("response_requested").length).toBe(before);
  });
});

describe("no spelling is carried over", () => {
  it("to another question: letters for the first name do not join the last name", async () => {
    const app = helper((k) => k === FIRST || k === "applicant.last_name"), t = await started(app);
    for (const ch of "EMI") { await t.says(`${ch}.`); await t.replies(t.line()); }
    put(app, FIRST, "Emily"); // typed on screen
    await t.c.applicationChanged();
    expect(t.conversation.snapshot().key).toBe("applicant.last_name");
    await t.replies(t.line());
    await spell(t, "OK");
    await t.replies(t.line());
    await t.says("That's it.");
    await t.replies(null, { tool: ["propose_answer", { value: "Ok" }] });
    expect(app.answer("applicant.last_name").candidate?.value).toBe("Ok");
  });
  it("to another person", async () => {
    const { scenario, ids } = syntheticHousehold(), app = memoryApplication(scenario.state);
    const a = app.onScreen({ type: "add_record", groupId: "household_member", tag: app.view().sections.flatMap((s) => s.groups).find((g) => g.groupId === "household_member")!.addTag! }).recordId!;
    const b = app.onScreen({ type: "add_record", groupId: "household_member", tag: app.view().sections.flatMap((s) => s.groups).find((g) => g.groupId === "household_member")!.addTag! }).recordId!;
    only(app, (k) => k === `${a}/person.first_name` || k === `${b}/person.first_name`);
    const t = await started(app);
    expect(t.conversation.snapshot().key).toBe(`${a}/person.first_name`);
    for (const ch of "JO") { await t.says(`${ch}.`); await t.replies(t.line()); }
    app.onScreen({ type: "set_aside", address: { fieldId: "person.first_name", recordId: a }, as: "deferred" });
    await t.c.applicationChanged();
    expect(t.conversation.snapshot().key).toBe(`${b}/person.first_name`);
    await t.replies(t.line());
    await spell(t, "AL");
    await t.replies(t.line());
    await t.says("That's it.");
    await t.replies(null, { tool: ["propose_answer", { value: "Al" }] });
    expect(app.answer("person.first_name", b).candidate?.value).toBe("Al");
    expect(app.answer("person.first_name", a).candidate).toBeNull();
    void ids;
  });
  it("from a correction that was called off", async () => {
    const { scenario, ids } = syntheticHousehold(), app = memoryApplication(scenario.state), t = await started(app);
    await t.says("Change Daniel's first name.");
    await t.replies(null, { tool: ["correct_answer", { question: `${ids.daniel}/person.first_name`, value: "Dan" }] });
    expect(t.conversation.snapshot().key).toBe(`${ids.daniel}/person.first_name`);
    await t.replies(t.line());
    for (const ch of "DA") { await t.says(`${ch}.`); await t.replies(t.line()); }
    await t.says("Never mind, leave it.");
    expect(app.answer("person.first_name", ids.daniel)).toMatchObject({ confirmed: { value: "Daniel" }, candidate: null });
    await t.replies(t.line());
    await t.says("Change Lucia's first name.");
    await t.replies(null, { tool: ["correct_answer", { question: `${ids.lucia}/person.first_name`, value: "Lucy" }] });
    await t.replies(t.line());
    await spell(t, "LU");
    expect(t.line()).toMatch(/(?:Got it: )?L, U\b/);
    expect(t.line()).not.toMatch(/D, A/);
  });
});

describe("final review", () => {
  it("unsure single letters while spelling are asked for again within the limit, not dropped as a hum", async () => {
    const app = helper(), t = await started(app);
    for (let i = 0; i < 3; i++) {
      await t.says("M.", { p: 0.1, ms: 600 });
      expect(decided(t), `attempt ${i + 1}`).toMatchObject({ status: "clarify" });
      await t.replies(t.line());
    }
    await t.says("M.", { p: 0.1, ms: 600 });
    expect(decided(t)).toMatchObject({ status: "rejected", reason: "clarify_limit:low_confidence" });
  });
  it("letters are dropped when a change of another answer comes in between, also when the same question comes back", async () => {
    const app = helper((k) => k === FIRST || k === "applicant.phone"), t = await started(app);
    put(app, "applicant.phone", "6145550100");
    for (const ch of "EM") { await t.says(`${ch}.`); await t.replies(t.line()); }
    await t.says("Change the phone number.");
    await t.replies(null, { tool: ["correct_answer", { question: "applicant.phone", value: "6145550142" }] });
    expect(app.answer("applicant.phone").candidate).toBeNull();
    expect(t.conversation.snapshot().key).toBe("applicant.phone");
    await settle(t);
    await t.says("Never mind, leave it.");
    expect(t.conversation.snapshot().key).toBe(FIRST);
    await settle(t);
    await spell(t, "AL");
    expect(t.line()).toMatch(/(?:Got it: )?A, L\./);
    await t.replies(t.line());
    await t.says("That's it.");
    await t.replies(null, { tool: ["propose_answer", { value: "Al" }] });
    expect(app.answer(FIRST).candidate?.value).toBe("Al");
  });
  it("letters are dropped when the question changes on screen and comes back", async () => {
    const app = helper((k) => k === FIRST || k === "applicant.last_name"), t = await started(app);
    for (const ch of "EM") { await t.says(`${ch}.`); await t.replies(t.line()); }
    const a = addressOf(FIRST), p = app.onScreen({ type: "propose", address: a, raw: "Emma" });
    await t.c.applicationChanged(); // now the read-back of what was typed
    app.onScreen({ type: "reject", address: a });
    await t.c.applicationChanged(); // and back to the same question
    expect(t.conversation.snapshot().key).toBe(FIRST);
    void p;
    await settle(t);
    await spell(t, "AL");
    expect(t.line()).toMatch(/(?:Got it: )?A, L\./);
  });
  it("an unrelated change on screen keeps the letters", async () => {
    const app = helper(), t = await started(app);
    for (const ch of "EM") { await t.says(`${ch}.`); await t.replies(t.line()); }
    app.onScreen({ type: "propose", address: addressOf("applicant.phone"), raw: "6145550142" });
    await t.c.applicationChanged();
    expect(t.conversation.snapshot().key).toBe(FIRST);
    await spell(t, "ILY");
    expect(t.line()).toMatch(/(?:Got it: )?E, M, I, L, Y\./);
  });
});

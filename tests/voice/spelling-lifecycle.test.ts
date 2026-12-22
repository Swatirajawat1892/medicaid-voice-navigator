import { describe, expect, it } from "vitest";
import { soundsSpelled, Spelling } from "@/core/voice/spelling";
import { CONTEXT_MODES } from "@/core/voice/selection";
import { simulatedCall, type SimulatedCall } from "../context/simulated-call";
import { turn } from "./fixtures";
import { memoryApplication } from "./talk";

/**
 * TASK-REL-003. The whole life of a spelled name: how it starts, how it is split, what was not heard, restarts, repeated letters
 * and the end. The transcripts are SIMULATED: what a transcriber could plausibly write for the same speech, with and without
 * punctuation and with different splits. The provider is MOCKED. SYNTHETIC data.
 */
type App = ReturnType<typeof memoryApplication>;
const addressOf = (key: string) => ({ fieldId: key, recordId: null });
const FIRST = "applicant.first_name";
function helper() {
  const app = memoryApplication();
  const put = (k: string, raw: unknown) => app.onScreen({ type: "confirm", address: addressOf(k), candidateId: app.onScreen({ type: "propose", address: addressOf(k), raw }).candidateId! });
  put("parties.respondent_role", "helper");
  put("parties.contact_is_person_1", false);
  for (let i = 0; i < 300; i++) {
    const s = app.view().steps.find((x) => !("key" in x && x.key === FIRST));
    if (!s) break;
    app.onScreen("key" in s ? { type: "set_aside", address: addressOf(s.key), as: "deferred" } : { type: "set_collection", groupId: s.groupId, status: "deferred" });
  }
  return app;
}
const decided = (t: SimulatedCall) => t.timeline("turn_decided").at(-1)!;
async function call(context: "full" | "bounded" = "full") {
  const app = helper(), t = await simulatedCall({ context, app });
  await t.replies(t.line());
  return { app, t };
}
/** The caller says each turn; the assistant answers what it is told, or calls the tool with what a careful model proposes. */
async function talk(t: SimulatedCall, said: readonly (string | [string, Parameters<SimulatedCall["says"]>[1]])[], name: string) {
  for (const s of said) {
    const [text, o] = typeof s === "string" ? [s, undefined] : s;
    await t.says(text, o);
    if (t.last().toolChoice !== "none") await t.replies(null, { tool: ["propose_answer", { value: name }] });
    // Then everything it is asked to say, read-backs included, heard to the end.
    await t.replies(t.line());
  }
}
const proposed = (app: App) => app.answer(FIRST).candidate?.value ?? null;
const t1 = (s: string) => turn(s, 1);

describe("what starts a spelling, whatever the punctuation", () => {
  it.each(["Emily E", "Emily, E", "Emily. E.", "Emily, E,", "Emily E M", "emily e, m", "Her name is Emily, E M I", "It's Emily, E", "Emily — E", "E", "E M I", "E-M-I-L-Y", "E. M. I. L. Y.", "E,M,I,L,Y", "e m i l y", "E, Em, I", "Emily, E, double L", "Emily, spelled E M I L Y", "Emily, that's E M I L Y"])("%j is spelling", (s) => expect(soundsSpelled(t1(s))).toBe(true));
  it.each(["I think so", "Emily is my name", "Emily, I think", "Emily, I", "A lot of people", "Why?", "You see", "Em, why", "Emily.", "I'm Emily", "Start over", "E as in Edward, M as in Mary"])("%j is not", (s) => expect(soundsSpelled(t1(s))).toBe(false));
  it("whose name it is depends on the question: \"my name is\" spells the speaker's own name only", () => {
    expect(soundsSpelled(t1("My name is Emily, E M I"), "speaker")).toBe(true);
    expect(soundsSpelled(t1("My name is Emily, E M I"), "other")).toBe(false);
  });
});

describe.each(CONTEXT_MODES)("the same name in different pieces (context: %s)", (context) => {
  it.each<[string, string[]]>([
    ["name and letters in three turns, no punctuation", ["Emily E", "M I", "L Y"]],
    ["with commas, the last turn without", ["Emily, E,", "M, I,", "L, Y"]],
    ["every letter on its own", ["E.", "M.", "I.", "L.", "Y.", "That's it."]],
    ["the name, then every letter on its own", ["Emily, E.", "M.", "I.", "L.", "Y."]],
    ["the name, then all letters", ["Emily.", "E M I L Y"]],
    ["letters alone, then done", ["E M I", "L Y", "That's it."]],
    ["letters with dots, then done", ["E. M.", "I. L. Y.", "That's all."]],
    ["a letter as its name", ["Emily, E, Em, I", "L, Y"]],
  ])("%s", async (_, said) => {
    const { app, t } = await call(context);
    await talk(t, said, "Emily");
    expect(proposed(app)).toBe("Emily");
    expect(t.line()).toBe("I have Emily, spelled E-M-I-L-Y. Is that right?");
    expect(app.answer(FIRST).confirmed).toBeNull();
  });
  it("an interrupted acknowledgement: the letters that cut it off still count", async () => {
    const { app, t } = await call(context);
    await t.says("Emily, E, M");
    await t.replies(t.line(), { heard: "cleared" });
    await talk(t, ["I, L, Y"], "Emily");
    expect(proposed(app)).toBe("Emily");
  });
});

describe("what was not heard is asked for, exactly", () => {
  it("an unclear group leaves a gap; the next answer fills it; nothing is guessed", async () => {
    const { app, t } = await call();
    await talk(t, ["Emily, E"], "Emily");
    await t.says("M, I", { p: 0.1 });
    expect(decided(t).status).toBe("clarify");
    expect(t.line()).toBe("Sorry, I didn't catch those letters. I have E. Which letters come after E?");
    await t.replies(t.line());
    await talk(t, ["M, I", "L, Y"], "Emily");
    expect(proposed(app)).toBe("Emily");
  });
  it("an answer to \"which letters come after E?\" that starts with E again is not doubled", async () => {
    const { app, t } = await call();
    await talk(t, ["Emily, E"], "Emily");
    await t.says("M, I", { p: 0.1 });
    await t.replies(t.line());
    await talk(t, ["E, M, I, L, Y"], "Emily");
    expect(proposed(app)).toBe("Emily");
  });
  it("a letter heard with little confidence is asked for by its place, and only that letter replaces it", async () => {
    const { app, t } = await call();
    await talk(t, ["Emily, E, M, I"], "Emily");
    await t.says("L, Y", { low: { L: 0.25 } });
    expect(decided(t).status).toBe("accepted");
    expect(t.line()).toBe("I'm not sure about the fourth letter. Which letter is fourth?");
    expect(proposed(app)).toBeNull();
    await t.replies(t.line());
    await talk(t, ["L"], "Emily");
    expect(proposed(app)).toBe("Emily");
  });
  it("too few letters for the name said: no proposal, the user is asked to go on", async () => {
    const { app, t } = await call();
    await talk(t, ["Emily, E, M, I", "That's it."], "Emily");
    expect(proposed(app)).toBeNull();
    expect(t.now()).toMatch(/rest of the spelling|letter/);
  });
  it("more letters than the name said: start again, nothing is cut off", async () => {
    const { app, t } = await call();
    await talk(t, ["Emily, E, M, M", "I, L, Y"], "Emily");
    expect(proposed(app)).toBeNull();
    expect(t.line()).toBe("Sorry, I have more letters than the name Emily has. Please spell it again from the start.");
  });
});

describe("restarts, repetitions and corrections", () => {
  it.each<[string, string[], string]>([
    ["the name said again starts over", ["Emily, E, X", "Emily, E, M, I, L, Y"], "Emily"],
    ["\"start over\"", ["Emily, E, X, X", "Start over.", "E, M, I, L, Y"], "Emily"],
    ["an overlap the name's length proves", ["Emily, E, M, I", "I, L, Y"], "Emily"],
    ["the whole spelling again", ["Emily, E, M, I", "E, M, I, L, Y"], "Emily"],
    ["\"No, N\" replaces one letter", ["A, M", "No, N", "N, A", "That's it."], "Anna"],
    ["a double letter", ["Anna, A, double N, A"], "Anna"],
    ["repeated pairs with the name said", ["Lulu, L, U", "L, U"], "Lulu"],
    ["repeated pairs without it are kept as said", ["L, U", "L, U", "That's it."], "Lulu"],
    ["a repeated first letter", ["B", "O", "B", "That's it."], "Bob"],
    ["a long name, one letter at a time", ["Christopher.", ..."CHRISTOPHER".split("")], "Christopher"],
  ])("%s", async (_, said, name) => {
    const { app, t } = await call();
    await talk(t, said, name);
    expect(proposed(app)).toBe(name);
  });
  it("the name alone, while spelling, drops the letters and is an answer of its own", async () => {
    const { app, t } = await call();
    await talk(t, ["E, X"], "Emily");
    await t.says("Emily.");
    expect(t.last().toolChoice).toMatchObject({ name: "propose_answer" });
    await t.replies(null, { tool: ["propose_answer", { value: "Emily" }] });
    expect(proposed(app)).toBe("Emily");
  });
});

describe("limits", () => {
  it("acknowledgements get short after the first, with a reminder now and then", async () => {
    const { t } = await call();
    const lines: string[] = [];
    for (const ch of "ABCDE") { await t.says(`${ch}.`); lines.push(t.line()); await t.replies(t.line()); }
    expect(lines[0]).toMatch(/^Got it: A\. Please go on, one letter at a time\. When you're done, just say: that's it\.$/);
    expect(lines.slice(1, 4)).toEqual(["A, B.", "A, B, C.", "A, B, C, D."]);
    expect(lines[4]).toMatch(/A, B, C, D, E\. Please go on/);
  });
  it("a spelling that goes on and on ends, and the screen is offered", async () => {
    const s = new Spelling("k");
    for (let i = 0; i < 45; i++) s.take(turn("A", i));
    expect(s.next()).toEqual({ kind: "too_long" });
    expect(s.ready).toBe(false);
  });
});

describe("the two failed live calls of 2026-12-22, replayed", () => {
  /**
   * ASSUMPTIONS. Transcripts are not stored, so these are reconstructed from the recorded turn splits, gate decisions and
   * durations: "Emily, E, M, I." from the recording arrived as "Emily, E" and a second turn with "M, I", whose letters were
   * below 0.2 (the gate's limit) and above 0.01. The live calls do not tell whether the transcriber wrote punctuation; both
   * forms are replayed.
   */
  it.each([["Emily, E,"], ["Emily, E"]])("the first call (%j): the unclear letters are asked for, and a person who answers gets the name", async (start) => {
    const { app, t } = await call();
    await talk(t, ["Emily."], "Emily");
    await talk(t, ["No, that's not right."], "Emily");
    await t.says(start, { next: () => t.starts() });
    await t.says("M, I.", { p: 0.1, ms: 2924 });
    expect(decided(t).status).toBe("clarify");
    expect(t.line()).toBe("Sorry, I didn't catch those letters. I have E. Which letters come after E?");
    await t.replies(t.line());
    // The scripted caller said "L, Y." here, heard unclearly as well.
    await t.says("L, Y.", { p: 0.1, ms: 2252 });
    expect(decided(t).status).toBe("clarify");
    expect(t.line()).toMatch(/^Sorry, I still didn't catch those letters\..*Which letters come after E\?$/);
    await t.replies(t.line());
    await talk(t, ["M, I, L, Y."], "Emily");
    expect(proposed(app)).toBe("Emily");
  });
  /**
   * The second call, turn by turn as recorded: which turns were split, which were unclear, and that each reply was heard before
   * the next turn began. "Emily, E, M, I." came as two turns, then three; "L, Y." once alone.
   */
  it("the second call: the scripted caller's sentences lead to the name on the third try, and nothing wrong on the way", async () => {
    const { app, t } = await call();
    await talk(t, ["Emily.", "No, that's not right."], "Emily");
    const lines: string[] = [];
    const settle = async () => {
      for (let n = t.requests.length, i = 0; i < 4; i++) {
        // Only what is spoken: a reply that calls a tool says nothing.
        if (t.last().toolChoice === "none") lines.push(t.line());
        if (t.last().toolChoice !== "none") await t.replies(null, { tool: ["propose_answer", { value: "Emily" }] });
        else await t.replies(t.line());
        if (t.requests.length === n) return;
        n = t.requests.length;
      }
    };
    // Turns 3-5: "Emily, E" | "M, I." unclear -> asked for; "L, Y." after the question was heard.
    await t.says("Emily, E", { next: () => t.starts() });
    await t.says("M, I.", { p: 0.1, ms: 2924 });
    await settle();
    expect(lines.at(-1)).toBe("Sorry, I didn't catch those letters. I have E. Which letters come after E?");
    await t.says("L, Y.", { ms: 2252 });
    await settle();
    // Taken as the answer to the question, as a person's would be. Three letters of five: the rest of the gap stays open.
    expect(lines.at(-1)).toBe("I missed some letters. I have E, L, Y. Which letters come after Y?");
    expect(proposed(app)).toBeNull();
    // Turns 6-8: the whole sentence again: "Emily, E" | "M, I," | "L, Y." unclear.
    await t.says("Emily, E", { next: () => t.starts() });
    await t.says("M, I,", { next: () => t.starts() });
    await t.says("L, Y.", { p: 0.1, ms: 1932 });
    await settle();
    expect(lines.at(-1)).toBe("Sorry, I didn't catch those letters. I have E, M, I. Which letters come after I?");
    expect(proposed(app)).toBeNull();
    // Turns 9-11: all three clear.
    await t.says("Emily, E", { next: () => t.starts() });
    await t.says("M, I,", { next: () => t.starts() });
    await t.says("L, Y.");
    await settle();
    expect(proposed(app)).toBe("Emily");
    expect(app.answer(FIRST).confirmed).toBeNull();
    // Never the whole question again, always what is missing.
    expect(lines).toEqual(["Sorry, I didn't catch those letters. I have E. Which letters come after E?", "I missed some letters. I have E, L, Y. Which letters come after Y?", "Sorry, I didn't catch those letters. I have E, M, I. Which letters come after I?", "I have Emily, spelled E-M-I-L-Y. Is that right?"]);
  });
});

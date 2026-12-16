import { describe, expect, it } from "vitest";
import { asksToHearQuestion } from "@/core/voice/speech";
import { asksForSomething, asksPrompt, knownQuestions, promptFor } from "@/core/voice/prompts";
import { indexView, type Step } from "@/core/voice/steps";
import { voiceSupport } from "@/core/voice/grounding";
import { projectApplication } from "@/core/application/view";
import { ohioMedicaidRegistry as reg } from "@forms/ohio-medicaid/2025-11";
import { scenario, syntheticHousehold } from "@forms/ohio-medicaid/2025-11/synthetic-application";
import { everyBranchOpen } from "../application/every-field";
import { memoryApplication, talk } from "./talk";

/** TASK-003D.1. The question planner is the authority: what it wants asked is asked, checked and, once, repeated. SYNTHETIC data. */
type Talk = Awaited<ReturnType<typeof talk>>;
const key = (t: Talk) => t.c.snapshot().key;
const FILLER = "Got it, thanks for confirming. Let me think about the next step with Emily's info.";
const WAITING = "Thanks for confirming that. I'm ready for the next question whenever it appears on your screen.";

/** The owner's test call: a genuinely empty application, a helper, and a contact person who is not Person 1. */
async function emily() {
  const t = await talk();
  await t.tell("I'm helping someone.", "helper");
  expect(key(t)).toBe("parties.contact_is_person_1");
  await t.plain("No.");
  await t.plain("Yes, that's correct.");
  expect(key(t)).toBe("parties.wants_authorized_representative");
  await t.plain("No.");
  await t.plain("Yes, that's correct.");
  expect(key(t)).toBe("applicant.first_name");
  t.speaks();
  await t.says("Emily.");
  await t.calls("propose_answer", { value: "Emily" });
  expect(t.line()).toBe("I have Emily, spelled E-M-I-L-Y. Is that right?");
  t.speaks();
  await t.says("Yes, that's correct.");
  return t;
}

describe("the owner's test call", () => {
  it("after Emily is confirmed, the same reply asks the next question, word for word and without a tool", async () => {
    const t = await emily();
    expect(t.app.answer("applicant.first_name").confirmed?.value).toBe("Emily");
    expect([t.c.revision, key(t)]).toEqual([8, "applicant.middle_name"]);
    expect(t.now()).toMatch(/^Say exactly: "(?:Got it|Thank you|Okay|Thanks)\. What is Emily's middle name, if any\?" Then stop and wait\.$/);
    expect(t.reply).toMatchObject({ toolChoice: "none", standalone: true, tools: [] });
  });
  it.each([["filler", FILLER], ["waiting for the question", WAITING], ["a bare acknowledgement", "Thank you."], ["sending the user to the screen", "I don't have the next question yet. Please read whatever is on the screen, and I'll help you answer it."]])("%s instead of the question: it was not asked, and is said again at once", async (_, text) => {
    const t = await emily();
    t.speaks({ text });
    expect(await t.recovers()).toBe(true);
    expect(t.events).toContainEqual(expect.objectContaining({ kind: "question", status: "not_said", fieldId: "applicant.middle_name" }));
    expect(t.now()).toBe('Say exactly: "What is Emily\'s middle name, if any?" Then stop and wait.');
    expect(t.reply.standalone).toBe(true);
    t.speaks();
    expect(await t.recovers()).toBe(false);
    await t.says("No, she doesn't have one.");
    expect(t.app.answer("applicant.middle_name").status).toBe("declined");
    expect(t.line()).toContain("What is Emily's last name?");
  });
  it("\"What's the next question?\" gets the question; nothing is skipped (revision 9 in the test call was a skipped middle name)", async () => {
    const t = await emily();
    t.speaks({ text: WAITING });
    const { revision } = t.c;
    const commands = t.app.s.commands.length;
    await t.says("What's the next question?");
    expect(t.now()).toBe('Say exactly: "Sure. What is Emily\'s middle name, if any?" Then stop and wait.');
    expect([t.c.revision, t.app.s.commands.length, t.app.answer("applicant.middle_name").status]).toEqual([revision, commands, "unanswered"]);
  });
});

describe("asking for the question", () => {
  const phrases = ["What's the next question?", "Continue.", "Ask me again.", "What do you need next?", "Okay, what's next?", "Can you repeat the question?", "Please go on.", "Next question, please.", "Sorry, what was the question?", "Can you say that again?", "I didn't hear that.", "Um, go ahead."];
  it.each(phrases)("%s", async (said) => {
    expect(asksToHearQuestion(said)).toBe(true);
    const t = await talk();
    await t.tell("I'm the contact person.", "contact_person");
    t.speaks();
    const { revision } = t.c;
    await t.says(said);
    expect([t.c.revision, key(t), t.reply.toolChoice]).toEqual([revision, "parties.contact_is_person_1", "none"]);
    expect(t.line()).toBe("Sure. Should you be listed first in the household?");
  });
  it.each(["Skip it.", "Skip to the next question.", "I don't know.", "Yes.", "No.", "My name is Next.", "Continue Care Center.", "It's the next street.", "Yes, that's right.", "Go ahead and write Daniel."])("is something else: %s", (said) => expect(asksToHearQuestion(said)).toBe(false));
  it("a pending value is read back again, and the request is not a yes", async () => {
    const t = await talk();
    await t.plain("I'm helping someone.");
    await t.calls("propose_answer", { value: "helper" });
    t.speaks();
    await t.says("Continue.");
    expect(t.line()).toBe("Sure. I have Someone helping. Is that right?");
    expect(t.app.answer("parties.respondent_role").confirmed).toBeNull();
    t.speaks();
    await t.says("Yes.");
    expect(t.app.answer("parties.respondent_role").confirmed?.value).toBe("helper");
  });
  it("uses the application as it is now, also after a change on screen", async () => {
    const t = await emily();
    t.app.onScreen({ type: "set_aside", address: { fieldId: "applicant.middle_name", recordId: null }, as: "declined" });
    await t.says("What's the next question?");
    expect(t.now()).toContain("What is Emily's last name?");
  });
});

describe("a question that was left out", () => {
  it("yes/no question: a yes after an acknowledgement answers nothing", async () => {
    const t = await talk();
    await t.tell("I'm helping someone.", "helper");
    t.speaks({ text: "Great, thanks for confirming." });
    expect(await t.recovers()).toBe(true);
    expect(t.line()).toBe("Should the contact person be listed first in the household?");
    await t.says("Yes."); // before it was heard
    expect(t.app.answer("parties.contact_is_person_1").status).toBe("unanswered");
  });
  it("list question: a no after an acknowledgement does not close the list", async () => {
    const { scenario: s } = syntheticHousehold();
    const app = memoryApplication(s.state);
    const t = await talk(app);
    for (let i = 0; i < 80 && t.c.snapshot().listId !== "employment"; i++) {
      const now = t.c.step;
      if ("field" in now) app.onScreen({ type: "set_aside", address: now.field.address, as: "deferred" });
      else if (now.kind !== "done") app.onScreen({ type: "set_collection", groupId: now.group.groupId, status: "deferred" });
      await t.c.refresh();
    }
    expect(t.c.snapshot()).toMatchObject({ kind: "more", listId: "employment" });
    await t.repeats();
    const prompt = t.line();
    const { revision } = t.c;
    t.speaks({ text: "Okay, I've noted that." });
    expect(await t.recovers()).toBe(true);
    expect(t.line()).toBe(prompt);
    await t.says("No.");
    expect(t.c.revision).toBe(revision);
    await t.repeats();
    t.speaks();
    await t.says("No.");
    expect(t.c.revision).toBe(revision + 1);
  });
  it("another question instead of the right one is not the right one", async () => {
    const t = await emily();
    t.speaks({ text: "Thank you. What is Emily's last name?" });
    expect(await t.recovers()).toBe(true);
    expect(t.line()).toBe("What is Emily's middle name, if any?");
  });
  it("the right question about somebody else is not the right one, and its yes or no answers nothing", async () => {
    const { scenario: s, ids } = syntheticHousehold();
    const app = memoryApplication(s.state);
    const t = await talk(app);
    for (let i = 0; i < 80 && key(t) !== `${ids.lucia}/person.is_pregnant`; i++) {
      const now = t.c.step;
      if ("field" in now) app.onScreen({ type: "set_aside", address: now.field.address, as: "deferred" });
      else if (now.kind !== "done") app.onScreen({ type: "set_collection", groupId: now.group.groupId, status: "deferred" });
      await t.c.refresh();
    }
    await t.repeats();
    expect(t.line()).toBe("Is Lucia pregnant?");
    for (const text of ["Is Daniel pregnant?", "Are you pregnant?", "Was Lucia pregnant recently?"]) {
      await t.repeats();
      t.speaks({ text });
      t.c.takeRepeat();
      const { revision } = t.c;
      await t.says("No.");
      expect(t.c.revision, text).toBe(revision);
    }
  });
  it("an interrupted yes/no question was not asked: the next yes answers nothing and the question comes again", async () => {
    const t = await talk();
    await t.tell("I'm the contact person.", "contact_person");
    t.speaks({ outcome: "interrupted" });
    await t.says("Yes.");
    expect(t.app.answer("parties.contact_is_person_1").status).toBe("unanswered");
    expect(t.now()).toContain("Should you be listed first in the household?");
  });
  it("one automatic repeat, then a clear failure on the page; a spoken request or the button starts over", async () => {
    const t = await emily();
    t.speaks({ text: FILLER });
    expect(await t.recovers()).toBe(true);
    expect(t.c.snapshot().delivery).toBe("ok");
    t.speaks({ text: WAITING });
    for (let i = 0; i < 5; i++) expect(await t.recovers()).toBe(false);
    expect(t.c.snapshot().delivery).toBe("failed");
    expect(t.events).toContainEqual(expect.objectContaining({ kind: "question", status: "undelivered" }));
    const { revision } = t.c;
    t.c.retry();
    expect(t.c.snapshot().delivery).toBe("ok");
    expect((await t.c.continue(t.turns)).instructions).toContain('Say exactly: "What is Emily\'s middle name, if any?"');
    await t.says("Ask me again.");
    t.speaks();
    expect([t.c.snapshot().delivery, t.c.revision]).toEqual(["ok", revision]);
  });
  it("no speech at all counts as left out", async () => {
    const t = await emily();
    t.c.onReplyStarted("silent", 1);
    t.c.onReplyMissing("silent");
    expect(await t.recovers()).toBe(true);
    expect(t.line()).toBe("What is Emily's middle name, if any?");
  });
  it("an edit on screen during the repeat: the new state is asked, and the edit stays", async () => {
    const t = await emily();
    t.speaks({ text: FILLER });
    const address = { fieldId: "applicant.middle_name", recordId: null };
    const p = t.app.onScreen({ type: "propose", address, raw: "Rose" });
    t.app.onScreen({ type: "confirm", address, candidateId: p.candidateId! });
    expect(await t.recovers()).toBe(true);
    expect(t.now()).toContain("What is Emily's last name?");
    expect(t.now()).not.toContain("middle name");
    expect(t.app.answer("applicant.middle_name")).toMatchObject({ confirmed: { value: "Rose", provenance: { source: "typed" } } });
  });
  it("the call ends while the question is cut off: the next call asks it again and nothing is lost", async () => {
    const t = await emily();
    t.speaks({ outcome: "interrupted" });
    const next = await talk(t.app);
    expect(next.now()).toMatch(/welcome back.*What is Emily's middle name, if any\?/is);
    await next.says("No.");
    expect(t.app.answer("applicant.middle_name").status).toBe("unanswered"); // not heard in this call yet
  });
});

describe("one long application without positioning", () => {
  it("every confirmation, skip and list answer is followed by the next question of the plan, 40 questions in a row", async () => {
    const t = await emily();
    const asked: string[] = [];
    const SAY: Record<string, [string, unknown]> = {
      last_name: ["Her last name is Example.", "Example"], date_of_birth: ["March 14th, 1988.", "1988-03-14"], phone: ["614 555 0100.", "6145550100"], sex: ["Female.", "female"],
      home_address: ["100 Sample Street, Columbus, Ohio, 43004.", { line1: "100 Sample Street", city: "Columbus", state: "OH", zip: "43004" }], health_programs: ["Medicaid for families.", ["families"]],
    };
    for (let i = 0; i < 90 && asked.length < 40; i++) {
      const before = t.c.step;
      if (before.kind === "done") break;
      // Whatever the plan wants now is what the reply says, in a reply of its own.
      const p = promptFor(indexView(t.view()), before)!;
      if (before.kind === "confirm") expect(t.now()).toMatch(/^Say exactly: "[^"]*Is that right\?"/);
      else {
        expect(t.now(), before.id).toContain(p.text);
        asked.push(before.id);
      }
      expect(t.reply.standalone, before.id).toBe(true);
      t.speaks();
      expect(await t.recovers(), before.id).toBe(false);
      if (before.kind === "confirm") await t.says("Yes, that's correct.");
      else if (before.kind === "add") {
        await t.says("Yes, Maria.");
        await t.calls("add_record", { list: before.group.groupId, name: "Maria" });
      } else if (before.kind === "more") await t.says("No.");
      else if ("field" in before) {
        const part = before.field.address.fieldId.split(".")[1]!;
        const a = SAY[part];
        if (before.field.dataType === "boolean") await t.says(part === "wants_health_coverage" ? "Yes." : "No.");
        else if (a) {
          await t.says(a[0]);
          await t.calls("propose_answer", { value: a[1] });
        } else await t.says("Skip that for now, please.");
      }
    }
    expect(asked.length).toBeGreaterThanOrEqual(40);
    expect(new Set(asked).size).toBe(asked.length); // nothing is asked twice
    expect(t.events.filter((e) => e.kind === "question" && e.status !== "asked_for")).toEqual([]);
  });
});

describe("recognizing the question", () => {
  const states = { applicant: everyBranchOpen().state, helper: scenario(reg, everyBranchOpen().state).set("parties.respondent_role", "helper").state, family: syntheticHousehold().scenario.state };
  it.each(Object.entries(states))("every voice question is recognized as itself and as no other question: %s", (_, state) => {
    const ix = indexView(projectApplication(reg, state));
    const known = knownQuestions(ix);
    const steps: Step[] = [...ix.fields.values()].filter((f) => voiceSupport(f) === "voice").map((field) => ({ id: field.key, kind: "answer", field }));
    const prompts = steps.map((s) => promptFor(ix, s)!);
    const missed = prompts.filter((p) => ![p.text, `Thank you. ${p.text}`, `Sorry, I didn't catch that. ${p.text}`].every((t) => asksPrompt(t, p, known))).map((p) => p.text);
    expect(missed).toEqual([]);
    const mixedUp: string[] = [];
    for (const p of prompts) for (const q of prompts) if (p.question !== q.question && !q.question.endsWith(` ${p.question}`) && asksPrompt(q.text, p, known)) mixedUp.push(`${q.text} taken for ${p.text}`);
    expect(mixedUp).toEqual([]);
    for (const p of prompts) for (const t of [FILLER, WAITING, "Okay.", "Is that right?"]) expect(asksPrompt(t, p, known), p.text).toBe(false);
    expect(prompts.length).toBeGreaterThan(40);
  });
  it("a request for a missing part must ask for something", () => {
    expect(["Is that amount before taxes?", "Please spell the last two letters.", "Which year was that?"].map(asksForSomething)).toEqual([true, true, true]);
    expect([FILLER, WAITING, "Got it.", "Please read whatever is on the screen."].map(asksForSomething)).toEqual([false, false, false, false]);
  });
});

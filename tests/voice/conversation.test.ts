import { describe, expect, it } from "vitest";
import type { FieldView } from "@/core/application/view";
import { AccessEndedError } from "@/core/voice/conversation";
import { syntheticHousehold } from "@forms/ohio-medicaid/2025-11/synthetic-application";
import { memoryApplication, talk } from "./talk";

/** TASK-003D. Every rule without a model: the assistant is scripted, the form engine is real. SYNTHETIC data. */
const ROLE = "parties.respondent_role";
const family = () => {
  const { scenario, ids } = syntheticHousehold();
  return { app: memoryApplication(scenario.state), ids, scenario };
};
const key = (id: string | null, f: string) => (id ? `${id}/${f}` : f);
const step = (t: Awaited<ReturnType<typeof talk>>) => t.c.snapshot();
/** Puts one question first by asking about its person, then skipping what comes before it. */
async function at(t: Awaited<ReturnType<typeof talk>>, k: string) {
  for (let i = 0; i < 80 && step(t).key !== k; i++) {
    const s = t.c.step;
    if (s.kind === "done") throw new Error(`never reached ${k}`);
    t.app.onScreen("field" in s ? { type: "set_aside", address: s.field.address, as: "deferred" } : { type: "set_collection", groupId: s.group.groupId, status: "deferred" });
    await t.c.refresh();
  }
  // As if the assistant now asks it.
  await t.repeats();
  return t;
}

describe("order and context", () => {
  it("starts with the plan's first question and says it is an AI and a demo", async () => {
    const t = await talk();
    expect(t.now()).toMatch(/AI assistant.*demo/s);
    expect(step(t)).toMatchObject({ kind: "answer", key: ROLE });
    expect(t.reply.toolChoice).toBe("none");
  });
  it("contains the current question only: no other questions, no whole form, no state", async () => {
    const { app } = family();
    const t = await talk(app);
    await t.says("Hello?");
    const text = t.reply.instructions;
    expect(text.length).toBeLessThan(4_500);
    const others = app.view().sections.flatMap((s) => s.groups).flatMap((g) => g.records).flatMap((r) => r.fields).filter((f: FieldView) => f.state === "unanswered" && f.key !== step(t).key && f.question !== (t.c.step as { field?: FieldView }).field?.question);
    expect(others.filter((f) => text.includes(f.question)).map((f) => f.key)).toEqual([]);
    expect(text).not.toMatch(/Sample Street|03\/14\/1988|candidateId|history|provenance/);
  });
  it("explains why a question applies, and gives the rest of the same job", async () => {
    const { app, ids } = family();
    const t = await at(await talk(app), key(ids.job2, "employment.pay_frequency"));
    await t.says("What was that?");
    expect(t.reply.instructions).toMatch(/Example Library/);
    expect(t.reply.instructions).not.toMatch(/Sample Bakery/);
  });
  it("the value schema fits the question, so a wrong shape cannot even be sent", async () => {
    const t = await talk();
    await t.says("Um, what do you mean?");
    const p = t.reply.tools.find((x) => x.name === "propose_answer")!.parameters as { properties: { value: unknown } };
    expect(p.properties.value).toEqual({ type: "string", enum: ["contact_person", "authorized_representative", "helper"] });
  });
  it("offers no tool for removing, creating, archiving, signing or submitting", async () => {
    const t = await talk(family().app);
    await t.says("Remove Daniel from the application.");
    expect(t.reply.tools.map((x) => x.name).join()).not.toMatch(/remove|archive|submit|sign|create|sql/i);
    const people = t.view().people.length;
    for (const name of ["remove_record", "archive", "submit", "execute"]) expect(await t.calls(name, {})).toMatchObject({ ok: false, code: "UNKNOWN_TOOL" });
    expect(t.view().people).toHaveLength(people);
    expect(t.reply.instructions).toMatch(/For removal, point to the screen/);
  });
});

describe("answering and confirming", () => {
  it("answer, read-back, yes: saved with the provenance of the spoken answer, then the next question", async () => {
    const t = await talk();
    await t.tell("I'm the contact person.", "contact_person");
    expect(t.app.answer(ROLE)).toMatchObject({ status: "confirmed", confirmed: { value: "contact_person", provenance: { source: "user_statement", evidenceRef: "voice:binding/turn_1" } } });
    expect(t.reply.instructions).toMatch(/CONFIRMED and saved/);
    expect(step(t).key).toBe("parties.contact_is_person_1");
  });
  it("a yes to a question is the answer; a yes to the read-back is the confirmation", async () => {
    const t = await talk();
    await t.tell("I'm the contact person.", "contact_person");
    await t.plain("Yes.");
    const f = "parties.contact_is_person_1";
    expect(t.app.answer(f)).toMatchObject({ status: "proposed", confirmed: null, candidate: { value: true } });
    await t.plain("Yes.");
    expect(t.app.answer(f)).toMatchObject({ status: "confirmed", confirmed: { value: true } });
  });
  it("a yes before anything was asked or read back confirms and answers nothing", async () => {
    const t = await talk();
    await t.says("Yes."); // the greeting has not been heard
    expect(t.app.s.state.revision).toBe(0);
    expect(await t.calls("propose_answer", { value: "contact_person" })).toMatchObject({ ok: false, code: "CHOICE_UNCLEAR" });
    expect(await t.calls("confirm_answer", { candidate_id: "cand_0001" })).toMatchObject({ ok: false, code: "NOT_THE_PENDING_VALUE" });
    expect(t.app.s.state.revision).toBe(0);
  });
  it("the model cannot confirm on its own: not without a read-back, not without the user's words", async () => {
    const t = await talk();
    t.speaks();
    await t.says("I'm helping someone.");
    const p = await t.calls("propose_answer", { value: "helper" });
    const id = p.output.candidate_id as string;
    expect(await t.calls("confirm_answer", { candidate_id: id })).toMatchObject({ ok: false, code: "CONFIRMATION_NOT_READ_BACK" });
    t.speaks();
    expect(await t.calls("confirm_answer", { candidate_id: id })).toMatchObject({ ok: false, code: "CONFIRMATION_UNCERTAIN" }); // nothing said since
    await t.says("What happens next?");
    expect(await t.calls("confirm_answer", { candidate_id: id })).toMatchObject({ ok: false, code: "CONFIRMATION_UNCERTAIN" });
    expect(t.app.answer(ROLE).confirmed).toBeNull();
  });
  it("a reply that did not really say the value is not a read-back", async () => {
    const t = await talk();
    t.speaks();
    await t.says("I'm helping someone.");
    await t.calls("propose_answer", { value: "helper" });
    t.speaks({ text: "Great, is that right?" });
    await t.says("Yes.");
    expect(t.app.answer(ROLE)).toMatchObject({ status: "proposed", confirmed: null });
    expect(t.now()).toMatch(/Say exactly: "I have Someone helping/);
  });
  it("a forgotten read-back is asked for again at once, one time, and as a sentence of its own", async () => {
    const t = await talk();
    t.speaks();
    await t.says("I'm helping someone.");
    await t.calls("propose_answer", { value: "helper" });
    expect(t.reply.standalone).toBe(true); // nothing said earlier can distract from it
    t.speaks({ text: "Okay." });
    expect([t.c.takeRepeat(), t.c.takeRepeat()]).toEqual([true, false]);
    await t.c.continue(t.turns);
    t.speaks({ text: "Okay." });
    expect(t.c.takeRepeat()).toBe(false); // no endless talking
  });
  it("an interrupted read-back confirms nothing until it was read again completely", async () => {
    const t = await talk();
    t.speaks();
    await t.says("I'm helping someone.");
    await t.calls("propose_answer", { value: "helper" });
    t.speaks({ outcome: "interrupted" });
    await t.says("Yes.");
    expect(t.app.answer(ROLE).confirmed).toBeNull();
    await t.plain("Yes.");
    expect(t.app.answer(ROLE).confirmed).toMatchObject({ value: "helper" });
  });
  it("no, a hesitation and a question are not a yes", async () => {
    for (const text of ["No.", "No, that's wrong.", "Maybe.", "Yes, but wait.", "Is it?"]) {
      const t = await talk();
      t.speaks();
      await t.says("I'm helping someone.");
      await t.calls("propose_answer", { value: "helper" });
      await t.plain(text);
      expect(t.app.answer(ROLE).confirmed, text).toBeNull();
    }
  });
  it("after a no, the value is dropped and the question asked again; a new value replaces it directly", async () => {
    const t = await talk();
    t.speaks();
    await t.says("I'm helping someone.");
    await t.calls("propose_answer", { value: "helper" });
    await t.plain("No, that's wrong.");
    expect(t.app.answer(ROLE)).toMatchObject({ status: "unanswered", candidate: null });
    expect(t.now()).toMatch(/ask what the right answer is/);
    t.speaks({ text: "Are you the contact person, an authorized representative, or someone helping?" });
    await t.says("I'm the contact person.");
    expect(t.reply.toolChoice).toEqual({ type: "function", name: "propose_answer" });
    await t.calls("propose_answer", { value: "contact_person" });
    await t.plain("Yes.");
    expect(t.app.answer(ROLE).confirmed).toMatchObject({ value: "contact_person" });
  });
  it("agreeing with a negative sentence by saying no is asked again, never guessed", async () => {
    const t = await talk();
    await t.tell("I'm the contact person.", "contact_person");
    await t.plain("No."); // contact is not Person 1
    const f = "parties.contact_is_person_1";
    expect(t.app.answer(f).candidate?.value).toBe(false);
    await t.plain("No, it isn't.");
    expect(t.app.answer(f)).toMatchObject({ confirmed: null, candidate: { value: false } });
    await t.plain("Yes, that's right.");
    expect(t.app.answer(f).confirmed?.value).toBe(false);
  });
  it("a later conversation starts over: the pending value is read back again before a yes counts", async () => {
    const app = memoryApplication();
    const first = await talk(app);
    first.speaks();
    await first.says("I'm helping someone.");
    await first.calls("propose_answer", { value: "helper" });
    first.speaks(); // heard completely, but the call ends here
    const second = await talk(app);
    expect(second.now()).toMatch(/welcome back.*Say exactly: "I have Someone helping/is);
    await second.says("Yes, that's correct.");
    expect(app.answer(ROLE).confirmed).toBeNull();
    await second.plain("Yes, that's correct.");
    expect(app.answer(ROLE).confirmed).toMatchObject({ value: "helper" });
  });
  it("uncertain audio never confirms", async () => {
    const t = await talk();
    t.speaks();
    await t.says("I'm helping someone.");
    await t.calls("propose_answer", { value: "helper" });
    t.speaks();
    await t.says("Yes.", { Yes: 0.05 });
    expect(t.app.answer(ROLE).confirmed).toBeNull();
  });
});

describe("changes on screen during the call", () => {
  it("a manual edit makes an earlier read-back worthless, and the yes is not applied to the new value", async () => {
    const t = await talk();
    t.speaks();
    await t.says("I'm helping someone.");
    await t.calls("propose_answer", { value: "helper" });
    t.speaks();
    const address = { fieldId: ROLE, recordId: null };
    const r = t.app.onScreen({ type: "propose", address, raw: "contact_person" });
    t.app.onScreen({ type: "confirm", address, candidateId: r.candidateId! });
    await t.says("Yes, that's correct.");
    expect(t.app.answer(ROLE)).toMatchObject({ confirmed: { value: "contact_person", provenance: { source: "typed" } }, candidate: null });
    expect(t.reply.instructions).toMatch(/changed on screen/);
    expect(step(t).key).toBe("parties.contact_is_person_1");
  });
  it("a tool call based on the older state does nothing", async () => {
    const t = await talk();
    t.speaks();
    await t.says("I'm helping someone.");
    t.app.onScreen({ type: "set_aside", address: { fieldId: "applicant.phone", recordId: null }, as: "deferred" });
    const before = t.app.s.state.revision;
    expect(await t.calls("propose_answer", { value: "helper" })).toMatchObject({ ok: false, code: "APPLICATION_CHANGED" });
    expect(t.app.s.state.revision).toBe(before);
  });
  it("an answer confirmed on screen is not asked again", async () => {
    const t = await talk();
    t.speaks();
    await t.says("I'm helping someone.");
    const p = await t.calls("propose_answer", { value: "helper" });
    t.app.onScreen({ type: "confirm", address: { fieldId: ROLE, recordId: null }, candidateId: p.output.candidate_id as string });
    await t.says("Hello?");
    expect(step(t).key).toBe("parties.contact_is_person_1");
  });
});

describe("tool calls", () => {
  it("a doubled call is applied once; the same ID for something else is refused; a superseded call does nothing", async () => {
    const t = await talk();
    t.speaks();
    await t.says("I'm helping someone.");
    expect(await t.calls("propose_answer", { value: "helper" }, { stale: true })).toMatchObject({ ok: false, code: "STALE_TURN" });
    const a = await t.calls("propose_answer", { value: "helper" }, { callId: "x" });
    const b = await t.calls("propose_answer", { value: "helper" }, { callId: "x" });
    expect([a.replayed, b.replayed, b.output.candidate_id]).toEqual([false, true, a.output.candidate_id]);
    expect(await t.calls("propose_answer", { value: "contact_person" }, { callId: "x" })).toMatchObject({ code: "CALL_ID_REUSED" });
    expect(t.app.s.commands).toHaveLength(1);
  });
  it("unreadable arguments, extra properties and invented fields are refused", async () => {
    const t = await talk();
    await t.plain("I'm helping someone.");
    for (const args of [{ value: "helper", revision: 3 }, { value: "helper", provenance: "typed" }, {}, { value: { a: { b: 1 } } }]) expect(await t.calls("propose_answer", args)).toMatchObject({ code: "INVALID_ARGUMENTS" });
    expect((await t.c.execute({ callId: "bad", name: "propose_answer", rawArguments: "{", turns: t.turns, stale: false })).code).toBe("INVALID_ARGUMENTS");
  });
});

describe("saving problems", () => {
  it("a lost answer: the outcome is looked up, and a saved value is not saved twice", async () => {
    const t = await talk();
    await t.plain("I'm helping someone.");
    t.app.s.fail = "after";
    expect(await t.calls("propose_answer", { value: "helper" })).toMatchObject({ ok: true });
    expect(t.app.s.commands).toHaveLength(1);
    expect(t.events).toContainEqual(expect.objectContaining({ kind: "outcome_unclear", status: "was_applied" }));
  });
  it("not saved is said, and nothing is claimed", async () => {
    const t = await talk();
    await t.plain("I'm helping someone.");
    t.app.s.fail = "before";
    expect(await t.calls("propose_answer", { value: "helper" })).toMatchObject({ ok: false, code: "NOT_SAVED" });
    expect(t.now()).toMatch(/could NOT be saved/);
  });
  it("while the outcome is unknown nothing else is sent; afterwards it goes on from the real state", async () => {
    const t = await talk();
    await t.plain("I'm helping someone.");
    t.app.s.fail = "after";
    const reconcile = t.app.port.reconcile;
    t.app.port.reconcile = () => Promise.reject(new Error("down"));
    expect(await t.c.execute({ callId: "a", name: "propose_answer", rawArguments: { value: "helper" }, turns: t.turns, stale: false })).toMatchObject({ code: "UNCLEAR" });
    expect(t.c.snapshot().saving).toBe("unclear");
    await expect(t.c.respond(t.turns)).rejects.toThrow();
    expect(t.app.s.commands).toHaveLength(1);
    t.app.port.reconcile = reconcile;
    t.app.s.fail = null;
    await t.says("Are you there?");
    expect(t.c.snapshot()).toMatchObject({ saving: "ok", kind: "confirm" });
  });
  it("an ended permission stops the conversation", async () => {
    const t = await talk();
    t.app.port.revision = () => Promise.reject(new AccessEndedError());
    await expect(t.c.respond(t.turns)).rejects.toBeInstanceOf(AccessEndedError);
  });
});

describe("the household", () => {
  const start = async () => {
    const { scenario, ids } = syntheticHousehold();
    // Only Person 1, with the list still open.
    const app = memoryApplication(scenario.state);
    app.onScreen({ type: "remove_record", recordId: ids.daniel });
    app.onScreen({ type: "remove_record", recordId: ids.lucia });
    app.onScreen({ type: "set_collection", groupId: "household_member", status: "open" });
    const t = await talk(app);
    for (let i = 0; i < 60 && step(t).listId !== "household_member"; i++) {
      const s = t.c.step;
      if (s.kind === "done") break;
      app.onScreen("field" in s ? { type: "set_aside", address: s.field.address, as: "deferred" } : { type: "set_collection", groupId: s.group.groupId, status: "deferred" });
      await t.c.refresh();
    }
    await t.c.repeat("");
    return { t, app };
  };
  it("two people named in one sentence become two records; names and relationships are only candidates", async () => {
    const { t, app } = await start();
    t.speaks({ text: "Is there anyone else who needs to be included on this application?" });
    await t.says("My husband Daniel and my daughter Lucia live with me.");
    expect(t.reply.toolChoice).toEqual({ type: "function", name: "add_record" });
    const a = await t.calls("add_record", { list: "household_member", name: "Daniel", relationship: "husband" });
    expect(a.ok).toBe(true);
    expect(t.reply.tools.map((x) => x.name)).toEqual(["add_record"]);
    const b = await t.calls("add_record", { list: "household_member", name: "Lucia", relationship: "daughter" });
    const [daniel, lucia] = [a.output.record as string, b.output.record as string];
    expect(app.answer("person.first_name", daniel)).toMatchObject({ status: "proposed", confirmed: null, candidate: { value: "Daniel" } });
    expect(app.answer("person.relationship_to_person_1", lucia)).toMatchObject({ status: "proposed", candidate: { value: "daughter" } });
    expect(app.answer("person.date_of_birth", lucia).status).toBe("unanswered");
    expect(app.answer("person.wants_health_coverage", daniel).status).toBe("unanswered");
    expect(t.now()).toMatch(/I have Daniel, spelled D-A-N-I-E-L/);
    await t.plain("Yes.");
    expect(app.answer("person.first_name", daniel).confirmed?.value).toBe("Daniel");
    expect(app.answer("person.first_name", lucia).confirmed).toBeNull();
    expect(await t.calls("add_record", { list: "household_member", name: "Daniel" })).toMatchObject({ ok: false });
  });
  it("nobody is added who was not named, and no name or relationship is invented", async () => {
    const { t, app } = await start();
    t.speaks({ text: "Is there anyone else who needs to be included on this application?" });
    await t.says("My daughter lives with me.");
    const n = app.view().people.length;
    expect(await t.calls("add_record", { list: "household_member", name: "Lucia", relationship: "daughter" })).toMatchObject({ code: "NOT_WHAT_WAS_SAID" });
    expect(await t.calls("add_record", { list: "household_member", relationship: "stepdaughter" })).toMatchObject({ code: "NOT_WHAT_WAS_SAID" });
    expect(app.view().people).toHaveLength(n);
    expect(await t.calls("add_record", { list: "household_member", relationship: "daughter" })).toMatchObject({ ok: true });
  });
  it("only a clear no finishes the list", async () => {
    const { t, app } = await start();
    const q = "Is there anyone else who needs to be included on this application?";
    const done = () => app.s.state.collections.household_member;
    t.speaks({ text: q });
    await t.says("Let me think.");
    expect(await t.calls("complete_collection", { list: "household_member" })).toMatchObject({ code: "NOT_WHAT_WAS_SAID" });
    expect(done()).toBe("open");
    t.speaks({ text: q });
    await t.says("No, that's everyone.");
    expect(done()).toBe("complete");
  });
  it("a relative is never made Person 1 by mistake", async () => {
    const t = await talk();
    await t.tell("I'm the contact person.", "contact_person");
    await t.plain("Yes.");
    await t.plain("Yes.");
    for (let i = 0; i < 30 && step(t).listId === null; i++) {
      const s = t.c.step;
      if ("field" in s) t.app.onScreen({ type: "set_aside", address: s.field.address, as: "deferred" });
      await t.c.refresh();
    }
    await t.c.repeat("");
    t.speaks({ text: "Shall I list you first in the household?" });
    await t.says("My husband Daniel.");
    expect(await t.calls("add_record", { list: "household_member", name: "Daniel", relationship: "husband" })).toMatchObject({ code: "PERSON_1_FIRST" });
    t.speaks({ text: "Shall I list you first in the household?" });
    await t.says("Yes.");
    expect(t.view().people).toMatchObject([{ isPrimary: true, name: null }]);
  });
});

describe("the right person", () => {
  it("each question names its person, and an answer lands only there", async () => {
    const { app, ids } = family();
    const t = await at(await talk(app), key(ids.lucia, "person.is_pregnant"));
    await t.says("Sorry?");
    expect(t.reply.instructions).toMatch(/This question is about: Lucia \(Person 3, daughter\)/);
    t.speaks();
    await t.says("No.");
    expect(app.answer("person.is_pregnant", ids.lucia).candidate?.value).toBe(false);
    expect(app.answer("person.is_pregnant", ids.maria).status).not.toBe("proposed");
    expect(t.now()).toMatch(/Lucia is not pregnant/);
  });
  it("changing focus changes nothing in the application, and unknown or unclear people are refused", async () => {
    const { app, ids } = family();
    const t = await talk(app);
    const revision = app.s.state.revision;
    await t.says("Can we go on with Lucia?");
    expect(await t.calls("select_record", { person: "Lucia" })).toMatchObject({ ok: true });
    expect(step(t).personId).toBe(ids.lucia);
    expect(app.s.state.revision).toBe(revision);
    await t.says("What about Emily?");
    expect(await t.calls("select_record", { person: "Lucia" })).toMatchObject({ code: "PERSON_UNCLEAR" });
  });
});

describe("corrections", () => {
  it("the old value stays until the new one is confirmed, and then goes to history", async () => {
    const { app, ids } = family();
    const t = await talk(app);
    const f = "person.date_of_birth";
    await t.says("I need to change Lucia's date of birth, it's November 21st, 2016.");
    expect(t.reply.instructions).toContain(`${ids.lucia}/${f}`);
    expect(await t.calls("correct_answer", { question: `${ids.lucia}/${f}`, value: "2016-11-21" })).toMatchObject({ ok: true });
    expect(app.answer(f, ids.lucia)).toMatchObject({ confirmed: { value: "2016-11-20" }, candidate: { value: "2016-11-21" } });
    await t.plain("Yes.");
    expect(app.answer(f, ids.lucia)).toMatchObject({ confirmed: { value: "2016-11-21" }, history: [{ value: "2016-11-20" }] });
  });
  it("several people have that answer: whose it is must have been said", async () => {
    const { app, ids } = family();
    const t = await talk(app);
    await t.says("The date of birth is wrong, it's November 21st, 2016.");
    expect(await t.calls("correct_answer", { question: `${ids.lucia}/person.date_of_birth`, value: "2016-11-21" })).toMatchObject({ code: "PERSON_UNCLEAR" });
    expect(t.now()).toMatch(/Ask whose answer/);
    await t.says("Daniel's date of birth is wrong, it's November 21st, 1986.");
    expect(await t.calls("correct_answer", { question: `${ids.lucia}/person.date_of_birth`, value: "1986-11-21" })).toMatchObject({ code: "PERSON_UNCLEAR" });
  });
  it("one person with two jobs: which job must have been said", async () => {
    const { app, ids } = family();
    const t = await talk(app);
    const pay = (id: string) => `${id}/employment.gross_pay`;
    await t.says("I want to change my pay to 900 dollars before taxes.");
    expect(await t.calls("correct_answer", { question: pay(ids.job1), value: "900" })).toMatchObject({ code: "PERSON_UNCLEAR" });
    expect(t.now()).toMatch(/Sample Bakery or Example Library/);
    await t.says("Change my pay at Sample Bakery to 900 dollars before taxes.");
    expect(await t.calls("correct_answer", { question: pay(ids.job1), value: "900" })).toMatchObject({ ok: true });
    expect(app.answer("employment.gross_pay", ids.job1)).toMatchObject({ confirmed: { value: { cents: 85000 } }, candidate: { value: { cents: 90000 } } });
  });
  it("a correction during another question goes to the right answer and adds nothing", async () => {
    const { app, ids } = family();
    const t = await talk(app);
    for (let i = 0; i < 60 && step(t).listId !== "employment"; i++) {
      const s = t.c.step;
      if ("field" in s) app.onScreen({ type: "set_aside", address: s.field.address, as: "deferred" });
      await t.c.refresh();
    }
    await t.c.repeat("");
    t.speaks({ text: "Does anyone in the household have another job?" });
    const jobs = () => app.view().sections.flatMap((s) => s.groups).find((g) => g.groupId === "employment")!.records.length;
    const before = jobs();
    await t.says("I need to change my pay at Sample Bakery. It's 900 dollars before taxes.");
    expect(t.reply.toolChoice).toEqual({ type: "function", name: "correct_answer" });
    expect(t.reply.instructions).toContain(`${ids.job1}/employment.gross_pay`);
    expect(await t.calls("add_record", { list: "employment", person: "Maria" })).toMatchObject({ ok: false, code: "NOT_WHAT_WAS_SAID" });
    expect(jobs()).toBe(before);
    expect(await t.calls("correct_answer", { question: `${ids.job1}/employment.gross_pay`, value: "900" })).toMatchObject({ ok: true });
    expect(t.now()).toMatch(/\$900 before taxes/);
  });
  it("an unclear new value keeps the conversation on that answer, so the next reply can give it", async () => {
    const { app, ids } = family();
    const t = await talk(app);
    const pay = `${ids.job1}/employment.gross_pay`;
    await t.says("Change my pay at Sample Bakery to 900 dollars.");
    expect(await t.calls("correct_answer", { question: pay, value: "900" })).toMatchObject({ ok: false, code: "BASIS_MISSING" });
    expect(step(t).key).toBe(pay);
    t.speaks({ text: "Is that amount before taxes?" });
    await t.says("Yes.");
    expect(app.answer("employment.gross_pay", ids.job1)).toMatchObject({ confirmed: { value: { cents: 85000 } }, candidate: { value: { cents: 90000 } } });
  });
  it.each(["900", "$900.00", "900 dollars before taxes", "nine hundred dollars"])("the notation of the model's amount does not matter: %s", async (value) => {
    const { app, ids } = family();
    const t = await talk(app);
    await t.says("I need to change my pay at Sample Bakery. It's $900 before taxes.");
    expect(await t.calls("correct_answer", { question: `${ids.job1}/employment.gross_pay`, value })).toMatchObject({ ok: true });
    expect(app.answer("employment.gross_pay", ids.job1).candidate?.value).toMatchObject({ cents: 90000, basis: "gross" });
  });
  it("without a new value the question is asked, and the old answer can be kept", async () => {
    const { app, ids } = family();
    const t = await talk(app);
    await t.says("I want to change Lucia's date of birth.");
    await t.calls("correct_answer", { question: `${ids.lucia}/person.date_of_birth`, value: "2016-11-20" });
    expect(t.now()).toMatch(/Ask for the new answer/);
    expect(step(t).key).toBe(`${ids.lucia}/person.date_of_birth`);
    t.speaks({ text: "What is Lucia's date of birth?" });
    await t.says("Never mind, skip it.");
    expect(app.answer("person.date_of_birth", ids.lucia)).toMatchObject({ status: "confirmed", confirmed: { value: "2016-11-20" } });
    expect(step(t).key).not.toBe(`${ids.lucia}/person.date_of_birth`);
  });
});

describe("money", () => {
  it("amount, then basis: the second answer completes the first; frequency is a separate question", async () => {
    const { app, ids } = family();
    app.onScreen({ type: "add_record", groupId: "employment", parentId: ids.daniel });
    const job = app.view().sections.flatMap((s) => s.groups).find((g) => g.groupId === "employment")!.records.at(-1)!.recordId;
    const t = await at(await talk(app), key(job, "employment.gross_pay"));
    // The question was cut off before "before taxes": the amount alone is not gross pay yet.
    t.speaks({ text: "How much does Daniel earn per pay", outcome: "interrupted" });
    await t.says("$1,200.");
    expect(await t.calls("propose_answer", { value: "1200" })).toMatchObject({ code: "BASIS_MISSING" });
    expect(app.answer("employment.gross_pay", job).status).not.toBe("proposed");
    t.speaks({ text: "Is that amount before taxes?" });
    await t.says("Yes.");
    expect(app.answer("employment.gross_pay", job).candidate?.value).toEqual({ currency: "USD", cents: 120000, basis: "gross" });
    await t.plain("Yes.");
    expect(step(t).key).toBe(key(job, "employment.pay_frequency"));
    expect(app.answer("employment.pay_frequency", job).status).toBe("unanswered");
  });
  it("not knowing is skipped, never zero", async () => {
    const { app, ids } = family();
    app.onScreen({ type: "add_record", groupId: "employment", parentId: ids.daniel });
    const job = app.view().sections.flatMap((s) => s.groups).find((g) => g.groupId === "employment")!.records.at(-1)!.recordId;
    const t = await at(await talk(app), key(job, "employment.gross_pay"));
    t.speaks();
    await t.says("I don't know.");
    expect(app.answer("employment.gross_pay", job)).toMatchObject({ status: "deferred", confirmed: null });
  });
});

describe("skipping and leaving blank", () => {
  const states = async (k: string, said: string) => {
    const t = await at(await talk(), k);
    t.speaks();
    await t.says(said);
    return [t.app.answer(k).status, t.reply.toolChoice, step(t).key !== k];
  };
  it.each([["applicant.middle_name", "No, I don't have one.", "declined"], ["applicant.middle_name", "Skip that for now, please.", "deferred"], ["applicant.other_phone", "There isn't one.", "declined"], ["applicant.phone", "I don't know.", "deferred"], ["applicant.phone", "I'd rather not say.", "deferred"], ["applicant.is_homeless", "Can we come back to that later?", "deferred"]] as const)("%s: %s", async (k, said, status) => {
    // A required question can be postponed, but never left blank for good.
    expect(await states(k, said)).toEqual([status, "none", true]);
  });
  it("an answer that happens to contain such a word is still an answer", async () => {
    const t = await talk();
    await t.tell("I'm the contact person.", "contact_person");
    await at(t, "applicant.first_name");
    t.speaks();
    await t.says("My name is Skip.");
    expect(t.reply.toolChoice).toEqual({ type: "function", name: "propose_answer" });
  });
});

describe("conditional questions", () => {
  it("declining coverage skips its follow-ups, and income still comes", async () => {
    const { app, ids } = family();
    const t = await talk(app);
    await t.says("Change Lucia's health coverage.");
    await t.calls("correct_answer", { question: `${ids.lucia}/person.wants_health_coverage`, value: "no" });
    t.speaks({ text: "Does Lucia want health coverage?" });
    await t.says("No.");
    await t.plain("Yes, that's right.");
    expect(app.answer("person.wants_health_coverage", ids.lucia).confirmed?.value).toBe(false);
    const open = app.view().steps.flatMap((s) => ("key" in s ? [s.key] : []));
    expect(open.some((k) => k.startsWith(`${ids.lucia}/person.is_pregnant`))).toBe(false);
    expect(app.view().sections.find((s) => s.sectionId === "step_3")!.applicability).toBe("applicable");
  });
  it("a newly needed appendix is announced, and none of its questions are asked", async () => {
    const { app } = family();
    const t = await at(await talk(app), "coverage.job_coverage_offered");
    t.speaks({ text: "Is anyone listed on this application offered health coverage from a job?" });
    await t.says("Yes.");
    await t.plain("Yes.");
    expect(app.view().sections.find((s) => s.sectionId === "appendix_a")!.applicability).toBe("applicable");
    expect(t.reply.instructions).toMatch(/Appendix A.*also needed.*can't be filled in by voice/);
    expect(step(t).kind).toBe("done");
    expect(t.now()).toMatch(/Do not say the application is finished/);
  });
  it("a reactivated answer is read back and kept only after a yes", async () => {
    const { scenario, ids } = syntheticHousehold();
    scenario.set("person.is_pregnant", false, ids.maria).set("person.wants_health_coverage", false, ids.maria).set("person.wants_health_coverage", true, ids.maria);
    const app = memoryApplication(scenario.state);
    const t = await at(await talk(app), key(ids.maria, "person.is_pregnant"));
    expect(step(t).kind).toBe("review");
    await t.says("Yes.");
    expect(app.view().sections.flatMap((s) => s.groups).flatMap((g) => g.records).flatMap((r) => r.fields).find((f) => f.key === key(ids.maria, "person.is_pregnant"))!.state).toBe("needs_review");
    t.speaks({ text: "Something changed, so let me check: I have: you are not pregnant. Is that right?" });
    await t.says("Yes, that's right.");
    expect(app.answer("person.is_pregnant", ids.maria)).toMatchObject({ status: "confirmed", confirmed: { value: false } });
    expect(app.answer("person.is_pregnant", ids.maria).recheck).toBeUndefined();
  });
});

describe("what is not collected", () => {
  it("a spoken ID number is not recorded and is removed from the conversation", async () => {
    const t = await talk();
    t.speaks();
    await t.says("My social is 123-45-6789.");
    expect(t.reply.forget).toBe(true);
    expect(t.reply.instructions).not.toMatch(/6789/);
    expect(t.now()).toMatch(/never taken by voice/);
    expect(t.app.s.state.revision).toBe(0);
    expect(JSON.stringify(t.events)).not.toMatch(/6789/);
  });
  it("no sensitive, signature or employer question ever becomes the current step", async () => {
    const { app } = family();
    const t = await talk(app);
    for (let i = 0; i < 90; i++) {
      const s = t.c.step;
      if (s.kind === "done") break;
      if ("field" in s) expect(["sensitive_id", "signature"]).not.toContain(s.field.dataType);
      app.onScreen("field" in s ? { type: "set_aside", address: s.field.address, as: "deferred" } : { type: "set_collection", groupId: s.group.groupId, status: "deferred" });
      await t.c.refresh();
    }
    expect(t.c.step.kind).toBe("done");
  });
  it("after repeated failures the question is left for the screen and the call goes on", async () => {
    const t = await talk();
    for (let i = 0; i < 4; i++) {
      t.speaks();
      await t.says("Purple elephants.");
      await t.calls("propose_answer", { value: "helper" });
      if (i === 1) expect(t.now()).toMatch(/type it on screen/);
    }
    expect(step(t).key).toBe("parties.contact_is_person_1");
    expect(t.app.s.state.revision).toBe(0);
  });
});

describe("going in circles", () => {
  it("a read-back that is refused again and again ends on the screen, not in a loop", async () => {
    const t = await talk();
    for (let i = 0; i < 4; i++) {
      t.speaks({ text: "Are you the contact person, an authorized representative, or someone helping?" });
      await t.says("I'm helping someone.");
      await t.calls("propose_answer", { value: "helper" });
      await t.plain("No, that's wrong.");
      if (i === 1) expect(t.now()).toMatch(/type it on screen/);
    }
    expect(step(t).key).toBe("parties.contact_is_person_1");
    expect(t.app.answer(ROLE)).toMatchObject({ confirmed: null, candidate: null });
  });
});

describe("an answer that stays incomplete", () => {
  it("is asked for a few times, then left for the screen", async () => {
    const t = await at(await talk(), "applicant.phone");
    for (let i = 0; i < 8 && step(t).key === "applicant.phone"; i++) {
      t.speaks({ text: "What is the phone number?" });
      await t.says("Six one four.");
      await t.calls("propose_answer", { value: "614" });
    }
    expect(step(t).key).not.toBe("applicant.phone");
    expect(t.app.answer("applicant.phone").status).not.toBe("confirmed");
  });
});

describe("events", () => {
  it("say what happened, never what was said", async () => {
    const t = await talk();
    await t.tell("I'm the contact person.", "contact_person");
    const kinds = t.events.map((e) => e.kind);
    for (const k of ["context_built", "grounding", "command", "read_back", "confirmation"]) expect(kinds).toContain(k);
    expect(JSON.stringify(t.events)).not.toMatch(/contact person|contact_person"/i);
  });
  it("loads the whole application once; later turns only ask for the revision", async () => {
    const t = await talk();
    let loads = 0;
    const load = t.app.port.load;
    t.app.port.load = () => { loads++; return load(); };
    await t.tell("I'm the contact person.", "contact_person");
    await t.plain("Yes.");
    expect(loads).toBe(0);
  });
});

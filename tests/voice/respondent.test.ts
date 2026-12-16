import { describe, expect, it } from "vitest";
import { syntheticHousehold } from "@forms/ohio-medicaid/2025-11/synthetic-application";
import { memoryApplication, talk } from "./talk";

/** TASK-003D.1. Who is answering, whom the answers are about, and when Appendix C is needed. The form engine decides all of it. SYNTHETIC data. */
const ROLE = "parties.respondent_role";
const REP = "parties.wants_authorized_representative";
type Talk = Awaited<ReturnType<typeof talk>>;
const key = (t: Talk) => t.c.snapshot().key;
const appendixC = (t: Talk) => t.view().sections.find((s) => s.sectionId === "appendix_c")!.applicability;
const yesNo = async (t: Talk, said: "Yes." | "No.") => { await t.plain(said); await t.plain("Yes, that's correct."); };
/** The role, in the user's words, as the server hears it. */
async function role(said: string, value: string) {
  const t = await talk();
  await t.tell(said, value);
  return t;
}

describe("who is answering", () => {
  it.each([
    ["I'm helping my mother apply.", "helper"], ["I'm applying for my mother.", "helper"], ["I'm filling it out on behalf of my father.", "helper"], ["I'm a nurse at the clinic.", "helper"], ["I'm a social worker, assisting a patient.", "helper"], ["I work at the hospital.", "helper"], ["I'm a hospital representative.", "helper"], ["I'm the patient representative here.", "helper"],
    ["I'm her authorized representative.", "authorized_representative"], ["I'm his legal guardian.", "authorized_representative"], ["I have power of attorney.", "authorized_representative"], ["I'm the contact person.", "contact_person"], ["I'm applying for myself.", "contact_person"],
  ] as const)("%s -> %s, and no other role is accepted", async (said, value) => {
    const t = await talk();
    t.speaks();
    await t.says(said);
    for (const other of ["contact_person", "authorized_representative", "helper"].filter((x) => x !== value)) expect(await t.calls("propose_answer", { value: other }), other).toMatchObject({ ok: false });
    expect(await t.calls("propose_answer", { value })).toMatchObject({ ok: true });
  });
  it("staff who are also the representative are asked which one it is", async () => {
    const t = await talk();
    t.speaks();
    await t.says("I'm a nurse and her authorized representative.");
    expect(await t.calls("propose_answer", { value: "helper" })).toMatchObject({ ok: false, code: "SEVERAL_READINGS" });
  });
});

describe("Appendix C", () => {
  it.each([["a relative", "I'm helping my mother apply."], ["healthcare staff", "I'm a nurse helping a patient."]])("%s who helps does not need it; naming a representative does, and the call goes on with the next question", async (_, said) => {
    const t = await role(said, "helper");
    expect(appendixC(t)).not.toBe("applicable");
    await yesNo(t, "No.");
    expect(key(t)).toBe(REP);
    expect(t.line()).toContain("Should an authorized representative be named for this application?");
    const declined = await role(said, "helper");
    await yesNo(declined, "No.");
    await yesNo(declined, "No.");
    expect(appendixC(declined)).toBe("not_applicable");
    expect(key(declined)).toBe("applicant.first_name");
    await t.plain("Yes.");
    expect(t.line()).toBe("I have: an authorized representative should be named for this application. Is that right?");
    expect(appendixC(t)).not.toBe("applicable"); // not before it is confirmed
    await t.plain("Yes, that's correct.");
    expect(appendixC(t)).toBe("applicable");
    expect(t.reply.instructions).toMatch(/Appendix C.*also needed.*can't be filled in by voice/);
    expect(t.now()).toContain("What is the contact person's first name?");
    t.speaks({ text: "Appendix C is also needed now; it is listed on the review page. Thank you. What is the contact person's first name?" });
    expect(await t.recovers()).toBe(false);
    await t.repeats();
    t.speaks({ text: "Appendix C is also needed now; it is listed on the review page." });
    expect(await t.recovers()).toBe(true);
  });
  it("a representative needs it at once, is not asked whether one should be named, and is never 'you'", async () => {
    const t = await role("I'm her authorized representative.", "authorized_representative");
    expect(appendixC(t)).toBe("applicable");
    expect(t.now()).toContain("Should the contact person be listed first in the household?");
    await yesNo(t, "Yes.");
    expect(key(t)).toBe("applicant.first_name");
    expect(t.view().steps.some((s) => "key" in s && s.key === REP)).toBe(false);
    expect(t.now()).toContain("What is the contact person's first name?");
  });
  it("no question of Appendix C is ever asked", async () => {
    const t = await role("I'm her authorized representative.", "authorized_representative");
    for (let i = 0; i < 120; i++) {
      const s = t.c.step;
      if (s.kind === "done") break;
      if ("field" in s) expect(s.field.sectionId).not.toBe("appendix_c");
      t.app.onScreen("field" in s ? { type: "set_aside", address: s.field.address, as: "deferred" } : { type: "set_collection", groupId: s.group.groupId, status: "deferred" });
      await t.c.refresh();
    }
    expect(t.c.step.kind).toBe("done");
    expect(appendixC(t)).toBe("applicable");
  });
});

describe("whom the answers are about", () => {
  /** A helper for Maria's family. */
  const helped = async (who = "helper") => {
    const { scenario, ids } = syntheticHousehold();
    scenario.set(ROLE, who);
    const app = memoryApplication(scenario.state);
    return { app, ids, t: await talk(app) };
  };
  const at = async (t: Talk, k: string) => {
    for (let i = 0; i < 90 && key(t) !== k; i++) {
      const s = t.c.step;
      if (s.kind === "done") throw new Error(`never reached ${k}`);
      t.app.onScreen("field" in s ? { type: "set_aside", address: s.field.address, as: "deferred" } : { type: "set_collection", groupId: s.group.groupId, status: "deferred" });
      await t.c.refresh();
    }
    return t.repeats();
  };
  it.each(["helper", "authorized_representative"])("%s: every question and read-back names the person; nothing says 'you'", async (who) => {
    const { t } = await helped(who);
    const said: string[] = [];
    for (let i = 0; i < 120; i++) {
      const s = t.c.step;
      if (s.kind === "done") break;
      await t.repeats();
      said.push(t.line());
      t.app.onScreen("field" in s ? { type: "set_aside", address: s.field.address, as: "deferred" } : { type: "set_collection", groupId: s.group.groupId, status: "deferred" });
      await t.c.refresh();
    }
    expect(said.length).toBeGreaterThan(20);
    expect(said.map((x) => x.replace(/You can say:.*/, "")).filter((x) => /\b(?:you|your)\b/i.test(x))).toEqual([]);
    expect(said.filter((x) => /Person \d/.test(x))).toEqual([]);
  });
  it.each(["I was born March 3rd, 1960.", "My birthday is March 3rd, 1960."])("the helper's own answer is not recorded for the patient: %s", async (said) => {
    const { app, t, ids } = await helped();
    await at(t, `${ids.lucia}/person.is_pregnant`);
    const id = app.onScreen({ type: "add_record", groupId: "household_member", tag: "additional" }).recordId!;
    await t.c.refresh();
    await at(t, `${id}/person.date_of_birth`);
    t.speaks();
    await t.says(said);
    expect(await t.calls("propose_answer", { value: "1960-03-03" })).toMatchObject({ ok: false, code: "WRONG_PERSON" });
    expect(app.answer("person.date_of_birth", id).status).toBe("unanswered");
    t.speaks({ text: "This question is about them. What is their date of birth?" });
    await t.says("I think it's March 3rd, 1950.");
    expect(await t.calls("propose_answer", { value: "1950-03-03" })).toMatchObject({ ok: true });
  });
  it("the helper's own phone number is not the contact person's", async () => {
    const t = await at(await role("I'm a nurse helping a patient.", "helper"), "applicant.phone");
    t.speaks();
    await t.says("My number is 614 555 0100.");
    expect(await t.calls("propose_answer", { value: "6145550100" })).toMatchObject({ ok: false, code: "WRONG_PERSON" });
    expect(t.app.answer("applicant.phone").status).toBe("unanswered");
  });
  it("\"Yes, I am\" from a helper is not the patient's yes", async () => {
    const { app, t, ids } = await helped();
    await at(t, `${ids.lucia}/person.is_pregnant`);
    expect(t.line()).toBe("Is Lucia pregnant?");
    t.speaks();
    await t.says("Yes, I am.");
    expect(app.answer("person.is_pregnant", ids.lucia).candidate).toBeNull();
  });
  it("the first person is asked for by name, without 'Person 1', and the helper is never listed by mistake", async () => {
    const t = await role("I'm helping my mother apply.", "helper");
    for (let i = 0; i < 40 && t.c.snapshot().listId !== "household_member"; i++) {
      const s = t.c.step;
      if ("field" in s) t.app.onScreen({ type: "set_aside", address: s.field.address, as: "deferred" });
      await t.c.refresh();
    }
    await t.repeats();
    expect(t.line()).toBe("Who should be listed first in the household?");
    t.speaks();
    await t.says("Yes.");
    expect(t.view().people).toHaveLength(0);
    t.speaks({ text: "Who should be listed first in the household?" });
    await t.says("Emily.");
    expect(t.reply.toolChoice).toEqual({ type: "function", name: "add_record" });
    await t.calls("add_record", { list: "household_member", name: "Emily" });
    expect(t.view().people).toMatchObject([{ isPrimary: true, name: "Emily" }]);
    expect(t.line()).toContain("I have Emily, spelled E-M-I-L-Y. Is that right?"); // only a candidate
  });
  it("a relationship is the one to the first person, in plain words", async () => {
    const { app, t, ids } = await helped();
    const k = `${ids.daniel}/person.relationship_to_person_1`;
    await t.says("Change Daniel's relationship to Maria.");
    await t.calls("correct_answer", { question: k, value: "her partner" });
    t.speaks({ text: "How is Daniel related to Maria?" });
    await t.says("He's her partner.");
    await t.calls("propose_answer", { value: "her partner" });
    expect(app.answer("person.relationship_to_person_1", ids.daniel).candidate?.value).toBe("partner");
    expect(t.line()).toBe("How is Daniel related to Maria? I have partner. Is that right?");
  });
});

describe("continuing without being told", () => {
  it.each([["a relative", "I'm helping my mother apply.", "helper"], ["staff", "I'm a nurse helping a patient.", "helper"], ["a representative", "I'm her authorized representative.", "authorized_representative"]])("%s is taken through at least 20 questions, each asked in full", async (_, said, value) => {
    const t = await role(said, value);
    let asked = 0;
    for (let i = 0; i < 80 && asked < 25 && t.c.step.kind !== "done"; i++) {
      const s = t.c.step;
      t.speaks();
      expect(await t.recovers(), s.id).toBe(false);
      if (s.kind === "confirm") await t.says("Yes, that's correct.");
      else {
        asked++;
        if (s.kind === "add") { await t.says("Emily."); await t.calls("add_record", { list: s.group.groupId, name: "Emily" }); } else if (s.kind === "more") await t.says("No.");
        else if ("field" in s && s.field.dataType === "boolean") await t.says(s.field.address.fieldId === "person.wants_health_coverage" ? "Yes." : "No.");
        else await t.says("Skip that for now, please.");
      }
    }
    expect(asked).toBe(25);
  });
});

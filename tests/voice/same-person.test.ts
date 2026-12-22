import { describe, expect, it } from "vitest";
import type { ApplicationCommand } from "@/core/application/commands";
import { contactIsPerson1 } from "@forms/ohio-medicaid/2025-11/voice";
import { memoryApplication, talk } from "./talk";

/**
 * Manual call of 2026-12-22: the household section asked for the name again, although the
 * contact person had given it in Step 1 and confirmed being the person listed first.
 * SYNTHETIC data; the assistant is scripted, the form engine is real.
 */
type App = ReturnType<typeof memoryApplication>;
const at = (fieldId: string, recordId: string | null = null) => ({ fieldId, recordId });
const put = (app: App, fieldId: string, raw: unknown) => app.onScreen({ type: "confirm", address: at(fieldId), candidateId: app.onScreen({ type: "propose", address: at(fieldId), raw }).candidateId! });

/** The contact person has answered Step 1; `same`: whether they said they are listed first. */
function contact(same: boolean, middle: "declined" | "Ann" = "declined") {
  const app = memoryApplication();
  put(app, "parties.respondent_role", "contact_person");
  put(app, "parties.contact_is_person_1", same);
  put(app, "applicant.first_name", "Maria");
  if (middle === "declined") app.onScreen({ type: "set_aside", address: at("applicant.middle_name"), as: "declined" });
  else put(app, "applicant.middle_name", middle);
  put(app, "applicant.last_name", "Example");
  app.onScreen({ type: "set_aside", address: at("applicant.suffix"), as: "declined" });
  return app;
}
/** Everything before the household list is left for later. */
async function toHousehold(t: Awaited<ReturnType<typeof talk>>) {
  for (let i = 0; i < 80; i++) {
    const s = t.c.step;
    if ((s.kind === "add" || s.kind === "more") && s.group.groupId === "household_member") break;
    if (s.kind === "done") throw new Error("never reached the household");
    const c: ApplicationCommand = "field" in s ? { type: "set_aside", address: s.field.address, as: "deferred" } : { type: "set_collection", groupId: s.group.groupId, status: "deferred" };
    t.app.onScreen(c);
    await t.c.refresh();
  }
  await t.repeats();
  return t;
}
const person1 = (app: App) => app.view().sections.flatMap((s) => s.groups).find((g) => g.groupId === "household_member")!.records[0]!.recordId;

describe("the contact person is the person listed first", () => {
  it("their name is not asked again: Person 1 takes the confirmed Step 1 name, with its source", async () => {
    const app = contact(true);
    const t = await toHousehold(await talk(app, undefined, { sameAnswers: contactIsPerson1 }));
    expect(t.line()).toMatch(/list you first/i);
    await t.plain("Yes.");
    const p1 = person1(app);
    expect(app.answer("person.first_name", p1)).toMatchObject({ status: "confirmed", confirmed: { value: "Maria", provenance: { source: "user_statement", evidenceRef: expect.stringContaining("copy_applicant_first_name") } } });
    expect(app.answer("person.last_name", p1)).toMatchObject({ status: "confirmed", confirmed: { value: "Example" } });
    // No middle name in Step 1 is no middle name here.
    expect(app.answer("person.middle_name", p1)).toMatchObject({ status: "declined" });
    expect(app.answer("person.suffix", p1)).toMatchObject({ status: "declined" });
    expect(t.c.snapshot().key ?? "").not.toMatch(/person\.(first|middle|last)_name|person\.suffix/);
    expect(t.events).toContainEqual(expect.objectContaining({ kind: "question", status: "reused", fieldId: "person.first_name" }));
  });
  it("a middle name is taken too", async () => {
    const app = contact(true, "Ann");
    const t = await toHousehold(await talk(app, undefined, { sameAnswers: contactIsPerson1 }));
    await t.plain("Yes.");
    expect(app.answer("person.middle_name", person1(app))).toMatchObject({ status: "confirmed", confirmed: { value: "Ann" } });
  });
  it("not the same person, or not confirmed yet: nothing is taken over and the name is asked", async () => {
    for (const app of [contact(false), (() => { const a = memoryApplication(); put(a, "parties.respondent_role", "contact_person"); a.onScreen({ type: "propose", address: at("parties.contact_is_person_1"), raw: true }); put(a, "applicant.first_name", "Maria"); return a; })()]) {
      const t = await toHousehold(await talk(app, undefined, { sameAnswers: contactIsPerson1 }));
      if (t.c.step.kind === "add" && t.c.step.yesAdds) await t.plain("Yes.");
      else {
        t.speaks();
        await t.says("My son, Daniel.");
        await t.calls("add_record", { list: "household_member", name: "Daniel" });
      }
      const p1 = person1(app);
      expect(app.answer("person.first_name", p1).confirmed?.value).not.toBe("Maria");
      expect(t.events.filter((e) => e.kind === "question" && e.status === "reused")).toEqual([]);
    }
  });
  it("a name already given for Person 1 is never replaced, and nobody else gets it", async () => {
    const app = contact(true);
    const t = await toHousehold(await talk(app, undefined, { sameAnswers: contactIsPerson1 }));
    await t.plain("Yes.");
    const p1 = person1(app);
    // Person 2 is added: only Person 1 is the contact.
    const tag = app.view().sections.flatMap((s) => s.groups).find((g) => g.groupId === "household_member")!.addTag;
    app.onScreen({ type: "add_record", groupId: "household_member", ...(tag ? { tag } : {}) });
    await t.c.refresh();
    await t.c.continue(t.turns);
    const records = app.view().sections.flatMap((s) => s.groups).find((g) => g.groupId === "household_member")!.records;
    expect(records).toHaveLength(2);
    expect(app.answer("person.first_name", records[1]!.recordId)).toMatchObject({ status: "unanswered", confirmed: null });
    expect(app.answer("person.first_name", p1).confirmed).toMatchObject({ value: "Maria" });
  });
});

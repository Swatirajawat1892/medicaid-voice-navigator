import { describe, expect, it } from "vitest";
import type { FieldView } from "@/core/application/view";
import { readAddress } from "@/core/voice/address";
import { ground } from "@/core/voice/grounding";
import { ohioMedicaidRegistry as reg } from "@forms/ohio-medicaid/2025-11";
import { fieldOf, household, input, turn, view } from "./fixtures";
import { memoryApplication, talk } from "./talk";

/** TASK-REL-001. Words that are clearly another kind of answer are not taken, and unusual real ones are. SYNTHETIC data. */
const AMOUNT = "900 dollars before taxes.", PAID = "It's $900 every two weeks.", OFTEN = "Every two weeks.", DATE = "March 4th, 1988.", PHONE = "614 555 0142.", EMAIL = "maria@example.org", DENIAL = "No, that's not right.", AGREE = "Yes, that's correct.", CHANGE = "I need to change my pay.", STREET = "100 Sample Street.", ZIP = "My zip is 43004.", HOURS = "I work 40 hours.";
const fields = [...view.sections.flatMap((s) => s.fields), ...view.sections.flatMap((s) => s.groups).flatMap((g) => g.records).flatMap((r) => r.fields)];
const any = (id: string): FieldView => fields.find((f) => f.address.fieldId === id) ?? ({ ...fieldOf("applicant.suffix"), key: id, address: { fieldId: id, recordId: null }, dataType: reg.field(id)!.dataType, question: reg.field(id)!.question.default } as FieldView);
const taken = (f: FieldView, value: unknown, said: string) => ground(input(f, value, said)).ok;
const bare = (s: string) => s.replace(/\.$/, "");

describe("parts of an address", () => {
  it.each([AMOUNT, PAID, OFTEN, DATE, PHONE, EMAIL, DENIAL, AGREE, CHANGE, HOURS, "Change my pay at Sample Bakery.", "I make 900 dollars.", "$900"])("%s is no part, whichever was asked for", (said) => {
    for (const asking of [null, "line1", "city", "state", "zip", "county", "which"]) expect(Object.values(readAddress(said, asking)).filter((v) => "value" in v && v.value !== null), `asked for ${asking}`).toEqual([]);
  });
  it("says what it sounded like", () => {
    expect(readAddress(AMOUNT, "city")).toEqual({ city: { problem: "That sounded like an amount of money, not the city." } });
    expect(readAddress(DATE, "zip")).toEqual({ zip: { problem: "That sounded like a date, not the ZIP code." } });
  });
  it.each([
    ["Dollar Bay.", "city", "Dollar Bay"], ["Truth or Consequences.", "city", "Truth or Consequences"], ["Correctionville.", "city", "Correctionville"], ["Gross.", "city", "Gross"], ["Price.", "city", "Price"], ["April.", "city", "April"], ["King of Prussia.", "city", "King of Prussia"],
    ["900 Dollar Street.", "line1", "900 Dollar Street"], ["12 March Road.", "line1", "12 March Road"], ["4 July Avenue.", "line1", "4 July Avenue"], ["100 Broadway.", "line1", "100 Broadway"], ["1988 Weekly Lane.", "line1", "1988 Weekly Lane"], ["40 Hours Way.", "line1", "40 Hours Way"],
    ["43004.", "zip", "43004"], ["Washington.", "state", "WA"], ["Oklahoma.", "state", "OK"],
  ])("%s is a possible answer to %s", (said, asking, value) => expect(readAddress(said, asking)[asking]).toEqual({ value }));
  it("\"OK\" alone is no state, \"Tulsa, OK\" is", () => {
    expect(readAddress("OK.", "state")).toEqual({});
    expect(readAddress("Tulsa, OK.", null)).toMatchObject({ state: { value: "OK" }, city: { value: "Tulsa" } });
    expect(readAddress("It's in Tulsa, OK 74103.", "city")).toMatchObject({ state: { value: "OK" }, zip: { value: "74103" } });
  });
  it("a correction of a part is still understood", () => {
    expect(readAddress("I need to change my zip code to 4 3 0 0 5.", null)).toEqual({ zip: { value: "43005" } });
    expect(readAddress("The city is Dublin, not Columbus.", null)).toMatchObject({ city: { value: "Dublin" } });
    expect(readAddress("Change it to Dublin.", "city")).toMatchObject({ city: { value: "Dublin" } });
    expect(readAddress("Change the city to Dublin.", "city")).toMatchObject({ city: { value: "Dublin" } });
    expect(readAddress("I need to change the city to Dublin.", "city")).toMatchObject({ city: { value: "Dublin" } });
  });
  it("the model cannot put such words into a part either", async () => {
    const app = memoryApplication(), t = await talk(app);
    for (let i = 0; i < 80 && t.c.snapshot().key !== "applicant.home_address"; i++) {
      const s = t.c.step;
      app.onScreen("field" in s ? { type: "set_aside", address: s.field.address, as: "deferred" } : { type: "set_collection", groupId: (s as { group: { groupId: string } }).group.groupId, status: "deferred" });
      await t.c.refresh();
    }
    await t.repeats();
    for (const [said, value] of [[AMOUNT, { line1: "900 dollars before taxes" }], [AMOUNT, { city: "dollars before taxes" }], [DENIAL, { city: "not right" }], [CHANGE, { city: "change my pay" }], [DATE, { line1: "March 4th" }]] as const) {
      t.speaks();
      await t.says(said);
      if (t.reply.toolChoice !== "none") await t.calls("propose_answer", { value });
      expect(t.events.filter((e) => e.accepted), said).toEqual([]);
    }
  });
});

describe("other kinds of answers", () => {
  it.each([AMOUNT, PAID, OFTEN, DATE, PHONE, EMAIL, DENIAL, AGREE, CHANGE])("%s is no name", (said) => {
    for (const v of [bare(said), "dollars before taxes", "dollars", "Every two weeks", "March 4th", "March", "right"]) expect(taken(fieldOf("applicant.first_name"), v, said), v).toBe(false);
  });
  it("an address is no name", () => expect(taken(fieldOf("applicant.first_name"), "Sample Street", STREET)).toBe(false));
  it.each([["April.", "April"], ["May.", "May"], ["My name is June.", "June"], ["Penny.", "Penny"], ["Grant.", "Grant"], ["Cash.", "Cash"], ["August.", "August"], ["Dollar.", "Dollar"]])("%s is a name", (said, v) => expect(taken(fieldOf("applicant.first_name"), v, said)).toBe(true));
  it.each([AMOUNT, PAID, OFTEN, DATE, PHONE, EMAIL, DENIAL, CHANGE])("%s is no employer, relationship or kind of income", (said) => {
    for (const id of ["employment.employer_name", "person.relationship_to_person_1", "other_income.other_type"]) expect(taken(any(id), bare(said), said), id).toBe(false);
  });
  it.each(["Dollar General", "Dollar Tree", "99 Cents Only Stores", "7-Eleven", "24 Hour Fitness", "First Tax Service", "March of Dimes", "Change Healthcare", "Correct Care", "Weekly Planet", "1-800-Flowers", "Two Weeks Notice Cafe", "Seven Days", "1984", "Change the World Foundation", "Fix My Phone"])("%s is an employer", (name) => expect(taken(any("employment.employer_name"), name, `${name}.`)).toBe(true));
  it("a question that asks for such words gets them", () => {
    expect(taken(any("employment.pay_frequency_other"), "Every ten days", "Every ten days.")).toBe(true);
    expect(taken(any("expense.frequency_other"), "Every two weeks", "Every two weeks.")).toBe(true);
    expect(taken(any("employer_coverage_person.enrollment_date"), "March 4th, 2027", "March 4th, 2027.")).toBe(true);
    expect(taken(any("applicant.suffix"), "the third", "The third.")).toBe(true);
  });
  it.each([[DATE, "1988"], [DATE, "4"], [ZIP, "43004"], [STREET, "100"], [HOURS, "40"], [PHONE, "614"], [OFTEN, "2"]])("%s is no amount of money (%s)", (said, v) => {
    for (const id of ["expense.amount", "yearly_income.this_year", "other_income.monthly_amount"]) expect(taken({ ...any(id), input: { ...any(id).input, grossOnly: false } }, v, said), id).toBe(false);
  });
  it.each([["900 dollars every two weeks before taxes.", "900"], ["1988 dollars before taxes.", "1988"], ["43,004 before taxes.", "43004"], ["One hundred before taxes.", "100"], ["I make 850 a week before taxes.", "850"], ["In March it was 900 dollars before taxes.", "900"]])("%s is an amount", (said, v) => expect(taken(fieldOf("employment.gross_pay", household.ids.job1), v, said)).toBe(true));
  it("a house number next to an amount is a second number: it asks which", () => expect(ground(input(fieldOf("employment.gross_pay", household.ids.job1), "900", "I get 900 dollars before taxes at 12 Oak Street."))).toMatchObject({ ok: false, code: "SEVERAL_READINGS" }));
  it("hours and an hourly wage are two numbers: it asks", () => expect(ground(input(fieldOf("employment.gross_pay", household.ids.job1), "15", "40 hours at 15 dollars an hour before taxes."))).toMatchObject({ ok: false, code: "SEVERAL_READINGS" }));
  it("a name in a sentence with an address is a name", () => expect(taken(fieldOf("applicant.first_name"), "Maria", "My name is Maria, I live at 12 Oak Street.")).toBe(true));
  it.each([[AMOUNT, "900"], [DATE, "1988"], [OFTEN, "2"], [ZIP, "43004"], ["43004.", "43004"], [PHONE, "614"], [STREET, "100"]])("%s is no number of children (%s)", (said, v) => expect(taken(fieldOf("person.babies_expected", household.ids.maria), v, said)).toBe(false));
  it.each([["Two.", "2"], ["Twins.", "2"], ["Just one.", "1"], ["2 babies.", "2"], ["Two children.", "2"]])("%s is a number of children", (said, v) => expect(taken(fieldOf("person.babies_expected", household.ids.maria), v, said)).toBe(true));
  it("an amount, a number of a phone or a street is no date", () => {
    const partial = { ...any("person.date_of_birth"), input: { ...any("person.date_of_birth").input, partialDate: true } };
    for (const said of ["1988 dollars.", "614 555 2006.", "2006 Sample Street."]) for (const v of ["1988", "2006"]) expect(taken(partial, v, said), said).toBe(false);
    expect(taken(partial, "2006", "In 2006.")).toBe(true);
    expect(taken(partial, "2006-03", "It was March 2006.")).toBe(true);
  });
  it("digits of an amount, a date or a ZIP code do not complete a phone number", () => {
    const f = fieldOf("applicant.phone");
    for (const other of [AMOUNT, "It was in 1988.", "March 4th, 1988."]) {
      const rest = "5550142000".slice(0, 10 - other.replace(/\D/g, "").length), turns = [turn(other, 1), turn(`${rest}.`, 2)];
      expect(ground(input(f, `${other.replace(/\D/g, "")}${rest}`, turns)).ok, other).toBe(false);
    }
    expect(ground(input(f, "6145550142", [turn("614 555", 1), turn("0142.", 2)])).ok).toBe(true);
  });
  it("an amount never becomes a new member of the household", async () => {
    const { scenario } = household, app = memoryApplication(scenario.state), t = await talk(app);
    for (let i = 0; i < 200 && t.c.snapshot().listId !== "household_member"; i++) {
      const s = t.c.step;
      if (s.kind === "done") break;
      app.onScreen("field" in s ? { type: "set_aside", address: s.field.address, as: "deferred" } : { type: "set_collection", groupId: s.group.groupId, status: "deferred" });
      await t.c.refresh();
    }
    const people = () => app.view().people.length, before = people();
    t.speaks();
    await t.says(AMOUNT);
    expect((await t.calls("add_record", { list: "household_member", name: "dollars before taxes" })).ok).toBe(false);
    expect(people()).toBe(before);
  });
});

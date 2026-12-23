import { describe, expect, it } from "vitest";
import { answerOnly, ground, matchChoices, readPeople, soundsLikeAnswer, voiceSupport } from "@/core/voice/grounding";
import { spokenChoices } from "@forms/ohio-medicaid/2025-11/voice";
import { ohioMedicaidForm } from "@forms/ohio-medicaid/2025-11";
import { fieldOf, household, input, turn, view } from "./fixtures";

const { ids } = household;
const g = (fieldId: string, recordId: string | null, value: unknown, said: Parameters<typeof input>[2], more = {}) => ground(input(fieldOf(fieldId, recordId), value, said, more));
const ok = (raw: unknown) => ({ ok: true, raw });
const refused = (code: string) => expect.objectContaining({ ok: false, code });

describe("names", () => {
  const mine = ["person.first_name", ids.maria] as const;
  const hers = ["person.first_name", ids.lucia] as const;
  const last = ["person.last_name", ids.daniel] as const;
  it("the speaker's own name follows the TASK-002.3 rules", () => {
    expect(g(...mine, "Surbhi", "My first name is Surbhi, S-U-R-B-H-I.")).toEqual(ok("Surbhi"));
    expect(g(...mine, "Surpi", "My name is Surpi, spelled S-U-R-B-H-I.")).toEqual(ok("Surbhi"));
    expect(g(...mine, "Emily", "I'm Maria and this is my friend Emily.")).toEqual(refused("NOT_WHAT_WAS_SAID"));
    expect(g(...mine, "Emily", "My friend's name is Emily.")).toEqual(refused("WRONG_PERSON"));
    expect(g(...mine, "Maria", "Great, let's start.")).toEqual(refused("NOT_WHAT_WAS_SAID"));
    expect(g(...mine, "Surbhi", [turn("My name is Surbhi.", 1, { Surbhi: 0.1 })])).toEqual(refused("SPELLING_UNCERTAIN"));
  });
  it("another person's name is taken from what is said about them, not from the speaker's own", () => {
    expect(g(...hers, "Lucia", "Her name is Lucia.")).toEqual(ok("Lucia"));
    expect(g(...hers, "Lucia", "My daughter's name is Lucia, L-U-C-I-A.")).toEqual(ok("Lucia"));
    expect(g(...hers, "Lucia", "Lucia.")).toEqual(ok("Lucia"));
    expect(g(...hers, "Maria", "My name is Maria.")).toEqual(refused("WRONG_PERSON"));
  });
  it("first and last name said together are split by position, never mixed up", () => {
    expect(g(...hers, "Lucia", "Lucia Example.")).toEqual(ok("Lucia"));
    expect(g(...last, "Example", "Daniel Example.")).toEqual(ok("Example"));
    expect(g(...last, "Example", "His last name is Example.")).toEqual(ok("Example"));
    expect(g(...last, "Daniel", "Daniel Example.")).not.toMatchObject({ ok: true });
    expect(g(...last, "Sample", "Daniel Example.")).not.toMatchObject({ ok: true });
  });
});

describe("yes or no", () => {
  const coverage = ["person.wants_health_coverage", ids.lucia] as const;
  it("needs the question to have been asked, a clear reply, and agreement", () => {
    expect(g(...coverage, "yes", "Yes, she does.")).toEqual(ok("yes"));
    expect(g(...coverage, "no", "No, not right now.")).toEqual(ok("no"));
    expect(g(...coverage, "yes", "Yes.", { asked: false })).toEqual(refused("NOT_ASKED_YET"));
    expect(g(...coverage, "yes", "No.")).toEqual(refused("NOT_WHAT_WAS_SAID"));
    expect(g(...coverage, "yes", "Well, she already has something.")).toEqual(refused("ANSWER_YES_OR_NO"));
    expect(g(...coverage, "no", "I don't know.")).toEqual(refused("USER_POSTPONED"));
  });
  it("marriage is not read out of other facts", () => expect(g("person.is_married", ids.daniel, "yes", "Daniel is my husband.")).toEqual(refused("ANSWER_YES_OR_NO")));
});

describe("choices", () => {
  it("the choice itself must be heard", () => {
    expect(g("person.sex", ids.lucia, "female", "She's a girl.")).toEqual(ok("female"));
    expect(g("person.sex", ids.lucia, "female", "Her name is Lucia.")).toEqual(refused("CHOICE_UNCLEAR"));
    expect(g("parties.respondent_role", null, "contact_person", "I'm applying for myself.")).toEqual(ok("contact_person"));
    expect(g("person.sex", ids.lucia, "female", "Male or female? Female, I mean male.")).toEqual(refused("SEVERAL_READINGS"));
  });
  it("self-employed is not employed; only what was named is recorded", () => {
    const f = ["income.employment_statuses", null] as const;
    expect(g(...f, ["self_employed"], "He's self-employed.")).toEqual(ok(["self_employed"]));
    expect(g(...f, ["employed", "self_employed"], "He's self-employed.")).toEqual(refused("NOT_WHAT_WAS_SAID"));
    expect(g(...f, ["employed"], "I'm employed and my husband is self-employed.")).toEqual(refused("NOT_WHAT_WAS_SAID"));
    expect(g(...f, ["employed", "self_employed"], "I'm employed and my husband is self-employed.")).toEqual(ok(["employed", "self_employed"]));
  });
  it("'none' is an answer only where the form offers it", () => {
    expect(g("income.other_types", null, ["none"], "No, nothing else.")).toEqual(ok(["none"]));
    expect(g("income.other_types", null, ["none"], "Hmm, let me see.")).toEqual(refused("CHOICE_UNCLEAR"));
    expect(g("income.employment_statuses", null, ["not_employed"], "No.")).toEqual(refused("CHOICE_UNCLEAR"));
  });
  it("spoken phrases belong to real choices, and no phrase means two of them", () => {
    for (const [id, map] of Object.entries(spokenChoices)) {
      const options = ohioMedicaidForm.fields.find((f) => f.id === id)!.options ?? [];
      for (const [value, phrases] of Object.entries(map)) {
        // Yes/no questions have no printed options: their "yes" phrases are checked in the yes/no test.
        if (value === "yes" && ohioMedicaidForm.fields.find((f) => f.id === id)!.dataType === "boolean") continue;
        expect(options.map((o) => o.value), id).toContain(value);
        for (const p of phrases) expect(matchChoices(p, options.map(({ value: v, label }) => ({ value: v, label })), map), `${id}: ${p}`).toEqual([value]);
      }
    }
  });
});

describe("dates", () => {
  const dob = ["person.date_of_birth", ids.lucia] as const;
  it("complete dates only; nothing is filled in", () => {
    expect(g(...dob, "2016-11-20", "November 20th, 2016.")).toEqual(ok("2016-11-20"));
    expect(g(...dob, "2016-11-20", "November 20th.")).toEqual(refused("DATE_INCOMPLETE"));
    expect(g(...dob, "2016-11-20", "11/20/16")).toEqual(refused("DATE_INCOMPLETE"));
    expect(g(...dob, "2016-02-30", "February 30th, 2016")).toEqual(refused("DATE_IMPOSSIBLE"));
    expect(g(...dob, "2016-11-21", "November 20th, 2016.")).toEqual(refused("NOT_WHAT_WAS_SAID"));
    expect(g(...dob, "2016-12-15", "She's ten years old.")).toEqual(refused("NOT_WHAT_WAS_SAID"));
  });
  it("the year may follow in the next reply; a correction wins; two dates are ambiguous", () => {
    expect(g(...dob, "2016-11-20", [turn("November 20th.", 1), turn("2016.", 2)])).toEqual(ok("2016-11-20"));
    expect(g(...dob, "2016-11-21", [turn("November 20, 2016.", 1), turn("No, November 21, 2016.", 2)])).toEqual(ok("2016-11-21"));
    expect(g(...dob, "2016-11-21", [turn("November 20, 2016.", 1), turn("November 21st.", 2), turn("2016.", 3)])).toEqual(ok("2016-11-21"));
    expect(g(...dob, "2016-11-20", "November 20, 2016 or November 21, 2016.")).toEqual(refused("SEVERAL_READINGS"));
  });
});

describe("money and frequency", () => {
  const pay = ["employment.gross_pay", ids.job2] as const;
  const often = ["employment.pay_frequency", ids.job2] as const;
  it("an amount alone is not gross pay unless it answers a question that said before taxes; take-home pay is refused", () => {
    // The question was not heard: the amount alone says nothing about taxes.
    expect(g(...pay, { amount: "1200" }, "$1,200.", { asked: false })).toEqual({ ok: false, code: "BASIS_MISSING", ask: expect.any(String), amount: 1200 });
    expect(g(...pay, { amount: "1200", basis: "gross" }, "That's $1,200.", { asked: false })).toEqual(refused("BASIS_MISSING")); // the model's word is not enough
    // Manual call of 2026-12-22: "How much do you earn per pay period, before taxes?" - "Nine hundred dollars."
    expect(g(...pay, { amount: "1200" }, "$1,200.")).toEqual(ok({ amount: "1200", basis: "gross" }));
    expect(g(...pay, { amount: "1200" }, "$1,200 before taxes.")).toEqual(ok({ amount: "1200", basis: "gross" }));
    expect(g(...pay, { amount: "900" }, "I take home $900.")).toEqual(refused("NET_PAY"));
  });
  it("the basis may be the answer to its own question", () => {
    expect(g(...pay, { amount: "1200" }, [turn("Yes.", 2)], { amount: 1200, basisAsked: true })).toEqual(ok({ amount: "1200", basis: "gross" }));
    expect(g(...pay, { amount: "1200" }, [turn("No, after taxes.", 2)], { amount: 1200, basisAsked: true })).toEqual(refused("NET_PAY"));
    expect(g(...pay, { amount: "1200" }, [turn("Yes.", 2)], { amount: 1200, basisAsked: false })).toEqual(refused("BASIS_MISSING"));
  });
  it("zero is a value, unknown is not, and several amounts are unclear", () => {
    expect(g(...pay, { amount: "0" }, "Zero, before taxes.")).toEqual(ok({ amount: "0", basis: "gross" }));
    expect(g(...pay, { amount: "0" }, "I don't know.")).toEqual(refused("USER_POSTPONED"));
    expect(g(...pay, { amount: "850" }, "Between 800 and 850 before taxes.")).toEqual(refused("SEVERAL_READINGS"));
    expect(g(...pay, { amount: "50" }, "Fifteen dollars before taxes.")).toEqual(refused("NOT_WHAT_WAS_SAID"));
  });
  it("every two weeks, twice a month and bimonthly stay apart", () => {
    expect(g(...often, "biweekly", "Every two weeks.")).toEqual(ok("biweekly"));
    expect(g(...often, "twice_monthly", "Every two weeks.")).toEqual(refused("NOT_WHAT_WAS_SAID"));
    expect(g(...often, "twice_monthly", "Twice a month.")).toEqual(ok("twice_monthly"));
    expect(g(...often, "twice_monthly", "Bimonthly.")).toEqual(refused("FREQUENCY_AMBIGUOUS"));
    expect(g(...often, "monthly", "It's $1,200.")).toEqual(refused("CHOICE_UNCLEAR"));
  });
});

describe("people", () => {
  const people = (said: string, speaker = true) => readPeople(said, view.people, speaker);
  it("finds known people by name, relationship or 'me'", () => {
    expect(people("It's Daniel.").ids).toEqual([ids.daniel]);
    expect(people("My daughter Lucia.").ids).toEqual([ids.lucia]);
    expect(people("my husband").ids).toEqual([ids.daniel]);
    expect(people("Me and Lucia.").ids).toEqual([ids.maria, ids.lucia]);
    expect(people("Everyone.").ids).toHaveLength(3);
    expect(people("I think it's Daniel.").ids).toEqual([ids.daniel]);
    expect(people("My friend Emily.").ids).toEqual([]);
  });
  it("'me' and 'my daughter' mean nothing when somebody else is answering", () => {
    expect(people("me", false).ids).toEqual([]);
    expect(people("my daughter", false).ids).toEqual([]);
  });
  it("two people with the same name have to be told apart", () => {
    const twins = view.people.map((p) => (p.recordId === ids.lucia ? { ...p, name: "Daniel (Person 3)", label: "Daniel (Person 3)" } : p.recordId === ids.daniel ? { ...p, name: "Daniel (Person 2)", label: "Daniel (Person 2)" } : p));
    expect(readPeople("Daniel", twins, true)).toEqual({ ids: [], ambiguous: true });
    expect(readPeople("Daniel, person 3", twins, true)).toEqual({ ids: [ids.lucia], ambiguous: false });
  });
});

describe("text, phone, email, address", () => {
  const employer = ["employment.employer_name", ids.job2] as const;
  it("text must have been said, clearly and together", () => {
    expect(g(...employer, "Sample Bakery", "I work at Sample Bakery.")).toEqual(ok("Sample Bakery"));
    expect(g(...employer, "Sample Bakeries", "I work at Sample Bakery.")).toEqual(refused("NOT_WHAT_WAS_SAID"));
    expect(g(...employer, "Bakery Sample", "I work at Sample Bakery.")).toEqual(refused("NOT_WHAT_WAS_SAID"));
    expect(g(...employer, "Sample Bakery", [turn("I work at Sample Bakery.", 1, { Bakery: 0.05 })])).toEqual(refused("TRANSCRIPT_UNCERTAIN"));
  });
  it.each([["I work at Green Garden.", "Green Garden"], ["It's called Blue River Cafe", "Blue River Cafe"], ["My employer is Sample Bakery.", "Sample Bakery"], ["He's my husband.", "husband"], ["She is my daughter", "daughter"], ["Lawn care", "Lawn care"], ["I do lawn care.", "lawn care"], ["The Corner Shop", "The Corner Shop"], ["My Little Bakery", "My Little Bakery"], ["Works", "Works"]])("the sentence around an answer is not part of it: %s", (said, answer) => {
    expect(answerOnly(said)).toBe(answer);
    expect(g(...employer, said, said)).toEqual(ok(answer));
  });
  it("phone numbers need all ten digits", () => {
    expect(g("applicant.phone", null, "6145550100", "It's 614-555-0100.")).toEqual(ok("6145550100"));
    expect(g("applicant.phone", null, "6145550100", [turn("614 555", 1), turn("0100", 2)])).toEqual(ok("6145550100"));
    // Two tries, each split by a pause: the earlier digits do not mix in.
    expect(g("applicant.phone", null, "6145550100", [turn("614", 1), turn("555", 2), turn("Six one four.", 3), turn("555-0100.", 4)])).toEqual(ok("6145550100"));
    expect(g("applicant.phone", null, "6145550100", "555 0100")).toEqual(refused("PART_MISSING"));
    expect(g("applicant.phone", null, "6145550101", "614 555 0100")).toEqual(refused("NOT_WHAT_WAS_SAID"));
  });
  it("email addresses must match exactly", () => {
    const f = { ...fieldOf("applicant.email"), state: "unanswered" as const };
    expect(ground(input(f, "maria@example.org", "maria at example dot org"))).toEqual(ok("maria@example.org"));
    expect(ground(input(f, "marla@example.org", "maria at example dot org"))).toEqual(refused("NOT_WHAT_WAS_SAID"));
  });
  // Manual call of 2026-12-22: an address with letters and digits was refused three times, then typed.
  it.each([
    ["s1smith@example.org", "s one smith at example dot org"],
    ["s1smith@example.org", "S 1 Smith at example.org."],
    ["s1smith@example.org", "My email is s, 1, smith at example dot org."],
    ["smith@example.org", "S-M-I-T-H at example dot org"],
    ["smith@example.org", "s m i t h at example dot org"],
    ["smith@example.org", "smith at the rate example dot org"],
    ["mary-jane@example.org", "mary-jane at example.org"],
    ["sone@example.org", "s one at example dot org"],
  ])("an email address said in pieces: %s", (value, said) => {
    const f = { ...fieldOf("applicant.email"), state: "unanswered" as const };
    expect(ground(input(f, value, said))).toEqual(ok(value));
  });
  it("an email address split by a pause; words the model did not hear the same way are refused", () => {
    const f = { ...fieldOf("applicant.email"), state: "unanswered" as const };
    expect(ground(input(f, "s1smith@example.org", [turn("s one smith", 1), turn("at example dot org", 2)]))).toEqual(ok("s1smith@example.org"));
    // The local part is all the words before "at": the model may not leave a piece out.
    expect(ground(input(f, "smith@example.org", "s one smith at example dot org"))).toEqual(refused("NOT_WHAT_WAS_SAID"));
    expect(ground(input(f, "smith@example.org", "I'm at home"))).toEqual(refused("NOT_WHAT_WAS_SAID"));
  });
  it("every part of an address must have been said; missing parts are asked for", () => {
    const a = { line1: "100 Sample Street", city: "Columbus", state: "OH", zip: "43004" };
    expect(g("applicant.home_address", null, a, "100 Sample St, Columbus, Ohio 43004.")).toEqual(ok(a));
    expect(g("applicant.home_address", null, a, "100 Sample Street in Columbus.")).toEqual({ ok: false, code: "PART_MISSING", ask: expect.stringContaining("state") });
    expect(g("applicant.home_address", null, a, [turn("100 Sample Street in Columbus, Ohio.", 1), turn("4 3 0 0 4", 2)])).toEqual(ok(a));
    expect(g("applicant.home_address", null, { ...a, county: "Franklin" }, "100 Sample St, Columbus, Ohio 43004.")).toEqual(refused("NOT_WHAT_WAS_SAID"));
  });
});

describe("what voice never collects", () => {
  it("sensitive, signature, employer and unsupported fields go to the screen", () => {
    for (const f of view.sections.flatMap((s) => [...s.fields, ...s.groups.flatMap((x) => x.records.flatMap((r) => r.fields))])) {
      if (["manual", "external", "unsupported"].includes(f.state)) {
        expect(voiceSupport(f), f.key).toBe("screen");
        expect(ground(input(f, "123-45-6789", "123-45-6789"))).toEqual(refused("NEEDS_SCREEN"));
      }
    }
    expect(voiceSupport(fieldOf("person.ssn", ids.maria))).toBe("screen");
  });
});

describe("noticing that a reply contains an answer", () => {
  const s = (fieldId: string, recordId: string | null, said: string, more = {}) => soundsLikeAnswer(input(fieldOf(fieldId, recordId), null, said, more));
  it.each([["person.date_of_birth", "March 3rd, 1990", true], ["person.date_of_birth", "What do you need that for?", false], ["person.sex", "She's female.", true], ["person.wants_health_coverage", "Yes, please.", true], ["person.first_name", "Her name is Lucia.", true], ["person.first_name", "Can you repeat that?", false]] as const)("%s: %s", (f, t, r) => expect(s(f, ids.lucia, t)).toBe(r));
});

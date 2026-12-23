import { describe, expect, it } from "vitest";
import { readAddress } from "@/core/voice/address";
import { ground } from "@/core/voice/grounding";
import { readDateParts, readDates, readEmails } from "@/core/voice/speech";
import { VoiceSessionController } from "@/integrations/realtime/voice-session-controller";
import { fieldOf, household, input, turn } from "./fixtures";

/**
 * The owner's second manual call (2026-12-22, 13.5 min): what went wrong, as regressions.
 * SYNTHETIC data; no provider.
 */
const { ids } = household;
const ok = (raw: unknown) => ({ ok: true, raw });
const refused = (code: string) => expect.objectContaining({ ok: false, code });
const asks = (code: string, question: string) => expect.objectContaining({ ok: false, code, question });
const g = (fieldId: string, recordId: string | null, value: unknown, said: Parameters<typeof input>[2], more = {}) => ground(input(fieldOf(fieldId, recordId), value, said, more));
const DOB = ["person.date_of_birth", ids.maria] as const;

describe("dates", () => {
  it("\"12 July 1997\" is a whole date, in words too", () => {
    expect(readDates("12 July 1997.")).toEqual([{ iso: "1997-07-12", problem: null }]);
    expect(readDates("twelve July 1997")).toEqual([{ iso: "1997-07-12", problem: null }]);
    expect(g(...DOB, "1997-07-12", "12 July 1997.")).toEqual(ok("1997-07-12"));
    // A number in front of a month without a year is no day of it.
    expect(readDates("I have 3 children born in July 1997")).toEqual([{ iso: "1997-07", problem: "NO_DAY" }]);
  });
  it("\"August\" ... \"2027\" ... \"twelve\": the pieces make the date, and only the missing one is asked for, word for word", () => {
    expect(readDateParts(["August", "2027.", "Twelve"])).toMatchObject({ iso: "2027-08-12", several: false });
    expect(g(...DOB, "2027-08-12", [turn("August", 1), turn("2027.", 2), turn("Twelve", 3)])).toEqual(ok("2027-08-12"));
    expect(g(...DOB, "2027-08-12", [turn("August", 1), turn("2027.", 2)])).toEqual(asks("DATE_INCOMPLETE", "Which day in August 2027?"));
    expect(g(...DOB, "1997-07-12", [turn("July 12", 1)])).toEqual(asks("DATE_INCOMPLETE", "July 12, and which year?"));
    // Two different months: nothing is put together.
    expect(readDateParts(["August", "September", "12", "2027"])).toMatchObject({ iso: null, several: true });
  });
});

describe("addresses", () => {
  it("\"Neal Street, Ohio\" names a street, never the city Neal", () => {
    expect(readAddress("Neal Street, Ohio.", null)).toEqual({ street: { value: "Neal Street" }, state: { value: "OH" } });
    expect(readAddress("Main Street in Dublin, Ohio", null)).toMatchObject({ street: { value: "Main Street" }, city: { value: "Dublin" } });
    expect(readAddress("101", "line1")).toEqual({ house: { value: "101" } });
    // The model's city from the street's name is not taken.
    const a = { line1: "101 Neal Street", city: "Neal", state: "OH", zip: "12345" };
    expect(g("employment.employer_address", ids.job2, a, "101 Neal Street, Ohio 12345.")).toEqual(refused("PART_MISSING"));
  });
});

describe("email and phone", () => {
  it("\"Priya\" ... \"@gmail.com\" is one address", () => {
    const f = { ...fieldOf("applicant.email"), state: "unanswered" as const };
    expect(readEmails("Priya @gmail.com")).toEqual(["priya@gmail.com"]);
    expect(ground(input(f, "priya@gmail.com", [turn("Priya", 1), turn("@gmail.com", 2)]))).toEqual(ok("priya@gmail.com"));
    expect(ground(input(f, "priya@gmail.com", [turn("Priya", 1), turn("gmail.com", 2)]))).toEqual(ok("priya@gmail.com"));
  });
  it("half an address: only the other half is asked for", () => {
    const f = { ...fieldOf("applicant.email"), state: "unanswered" as const };
    expect(ground(input(f, "x@gmail.com", "at gmail dot com"))).toEqual(asks("PART_MISSING", 'What comes before "at gmail dot com"?'));
    expect(ground(input(f, "priya@gmail.com", "Priya"))).toEqual(asks("PART_MISSING", "And what comes after the at sign?"));
  });
  it("an incomplete phone number keeps its digits and asks for the rest; too many digits are said to be too many", () => {
    expect(g("applicant.phone", null, "6145550100", [turn("614 555", 1)])).toEqual(asks("PART_MISSING", "I have 614 555. What are the last 4 digits?"));
    expect(g("applicant.phone", null, "6145550100", [turn("614 555", 1), turn("0100", 2)])).toEqual(ok("6145550100"));
    expect(g("applicant.phone", null, "6145550100", "614 555 0100 22")).toEqual(asks("PART_MISSING", "I heard more than ten digits. The form takes a ten-digit number, without a country code. Could you say it again, please?"));
  });
});

describe("natural answers", () => {
  it("\"U.S. citizen\" answers the citizenship question with yes; a \"not\" never does", () => {
    const f = ["person.is_us_citizen_or_national", ids.maria] as const;
    expect(g(...f, true, "U.S. citizen")).toEqual(ok("yes"));
    expect(g(...f, true, "I'm an American citizen.")).toEqual(ok("yes"));
    expect(g(...f, true, "Not a citizen.")).toEqual(refused("NOT_WHAT_WAS_SAID"));
    expect(g(...f, true, "Maybe a citizen")).toEqual(refused("ANSWER_YES_OR_NO"));
  });
  it("\"None\" picks the none option also when the question was cut off; a bare \"no\" needs the whole question", () => {
    const none = fieldOf("expenses.types").choices.find((c) => fieldOf("expenses.types").input.exclusive.includes(c.value))!.value;
    expect(g("expenses.types", null, [none], "None", { asked: false })).toEqual(ok([none]));
    expect(g("expenses.types", null, [none], "No.", { asked: false })).toEqual(refused("CHOICE_UNCLEAR"));
    expect(g("expenses.types", null, [none], "No.")).toEqual(ok([none]));
  });
});

describe("interrupting the assistant", () => {
  it("the page's barge-in stops the reply at the provider and is recorded as such", async () => {
    const sent: Record<string, unknown>[] = [];
    const c = new VoiceSessionController({ backend: { version: async () => 0, planResponse: () => ({ forced: false }), readBackIds: async () => [], onPlayback: async () => false, execute: async () => ({ output: null, entry: {}, applied: false }), onCancelledCall: async () => undefined }, send: (e) => { sent.push(e); return true; }, clock: () => 0, gate: "guarded" });
    await c.handle({ type: "response.created", response: { id: "r1" } });
    await c.handle({ type: "output_audio_buffer.started", response_id: "r1" });
    await c.idle();
    c.interruptNow("barge_in");
    expect(sent.map((e) => e.type)).toEqual(expect.arrayContaining(["response.cancel", "output_audio_buffer.clear"]));
    expect(c.timeline).toContainEqual(expect.objectContaining({ kind: "interruption", reason: "barge_in" }));
  });
});

describe("an address in pieces, in the conversation", () => {
  it("\"Neal Street, Ohio.\" ... \"101\": the number completes the street, and the city is asked for, not guessed", async () => {
    const { memoryApplication, talk } = await import("./talk");
    const t = await talk(memoryApplication());
    for (let i = 0; i < 40 && t.c.snapshot().key !== "applicant.home_address"; i++) {
      const s = t.c.step;
      if (s.kind === "done") throw new Error("never reached the home address");
      t.app.onScreen("field" in s ? { type: "set_aside", address: s.field.address, as: "deferred" } : { type: "set_collection", groupId: s.group.groupId, status: "deferred" });
      await t.c.refresh();
    }
    await t.repeats();
    t.speaks();
    await t.says("Neal Street, Ohio.");
    await t.calls("propose_answer", { value: { line1: "Neal Street", city: "Neal", state: "OH" } });
    expect(t.line()).toContain("What is the house number on Neal Street?");
    t.speaks();
    await t.says("101");
    expect(t.line()).toMatch(/which city/i);
    t.speaks();
    await t.says("Columbus");
    t.speaks();
    await t.says("4 3 0 0 4");
    expect(t.app.answer("applicant.home_address").candidate?.value).toMatchObject({ line1: "101 Neal Street", city: "Columbus", state: "OH", zip: "43004" });
  });
});

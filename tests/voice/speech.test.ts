import { describe, expect, it } from "vitest";
import { readAmounts, readDates, readDigits, readEmails, readFrequencies, readPayBasis, readPhoneDigits, readPlainYesNo, readPostpone, readsAsZero, readYesNo } from "@/core/voice/speech";

describe("yes and no", () => {
  it.each([["Yes.", "yes"], ["Yeah, I do.", "yes"], ["I do.", "yes"], ["No.", "no"], ["No, I don't.", "no"], ["Not right now.", "no"], ["She doesn't.", "no"], ["Nobody does.", "no"],
    ["Maybe.", "unclear"], ["I don't know.", "unclear"], ["I'm not sure.", "unclear"], ["Yes, no, wait.", "unclear"], ["Yes?", "unclear"], ["I'm single.", "unclear"], ["", "unclear"], ["It depends.", "unclear"]] as const)("%s -> %s", (t, p) => expect(readYesNo(t)).toBe(p));
  it.each([["Yes.", "yes"], ["Yes, that's correct.", "yes"], ["Yes I do.", "yes"], ["No.", "no"], ["No, that's everyone.", "no"], ["No, nothing else.", "no"], ["No, I don't.", "no"],
    ["Yes, my brother is coming tomorrow.", "unclear"], ["No, add my daughter Lucia.", "unclear"], ["No, it's Marie.", "unclear"], ["Yes, before taxes.", "unclear"]] as const)("only a plain answer may be acted on directly: %s -> %s", (t, p) => expect(readPlainYesNo(t)).toBe(p));
  it("postponing and leaving blank", () => {
    expect(readPostpone("Can we come back to that later?")).toEqual({ later: true, blank: false });
    expect(readPostpone("I don't know.")).toEqual({ later: true, blank: false });
    expect(readPostpone("I'd rather not say.")).toEqual({ later: false, blank: true });
    expect(readPostpone("My name is Skippy.")).toEqual({ later: false, blank: false });
  });
});

describe("amounts", () => {
  it.each([["$1,200", [1200]], ["I make 850 dollars.", [850]], ["$1,234.50 gross", [1234.5]], ["twelve hundred dollars", [1200]], ["eight hundred and fifty dollars", [850]], ["two thousand five hundred", [2500]],
    ["one thousand two hundred thirty four dollars and fifty cents", [1234.5]], ["zero", [0]], ["between 800 and 900", [800, 900]], ["that one", []], ["on the 15th", []], ["about 12k", []], ["no idea", []], ["twenty-five", [25]]] as [string, number[]][])("%s", (t, v) => expect(readAmounts(t)).toEqual(v));
  it("zero must be said; not knowing is not zero", () => {
    expect([readsAsZero("Nothing."), readsAsZero("I don't know."), readsAsZero("Nothing comes to mind right now, sorry about that."), readsAsZero("No idea")]).toEqual([true, false, false, false]);
  });
  it("pay basis is only what was said", () => {
    expect([readPayBasis("850 before taxes"), readPayBasis("that's my take-home pay"), readPayBasis("850 dollars"), readPayBasis("gross, not net")]).toEqual(["gross", "net", null, "both"]);
  });
});

describe("pay frequency", () => {
  it.each([["Every two weeks.", ["biweekly"]], ["every other week", ["biweekly"]], ["Bi-weekly", ["biweekly"]], ["twice a month", ["twice_monthly"]], ["semi-monthly", ["twice_monthly"]], ["on the first and fifteenth", ["twice_monthly"]], ["weekly", ["weekly"]], ["every Friday", ["weekly"]],
    ["once a month", ["monthly"]], ["bimonthly", ["twice_monthly", "monthly"]], ["twice a week", []], ["fifteen dollars an hour", []], ["$850 a week", ["weekly"]], ["I don't know", []]] as [string, string[]][])("%s", (t, v) => expect(readFrequencies(t)).toEqual(v));
});

describe("dates", () => {
  const iso = (t: string) => readDates(t).map((d) => d.iso ?? d.problem);
  it.each([["March 14, 1988", ["1988-03-14"]], ["It's March 14th, 1988.", ["1988-03-14"]], ["March fourteenth nineteen eighty eight", ["1988-03-14"]], ["march fourteen nineteen eighty-eight", ["1988-03-14"]], ["the 14th of March 1988", ["1988-03-14"]], ["the twenty first of July two thousand sixteen", ["2016-07-21"]],
    ["November twentieth, twenty sixteen", ["2016-11-20"]], ["3/14/1988", ["1988-03-14"]], ["1988-03-14", ["1988-03-14"]], ["July second nineteen oh five", ["1905-07-02"]],
    ["March 14", ["NO_YEAR"]], ["3/14/88", ["SHORT_YEAR"]], ["March 14, 88", ["SHORT_YEAR"]], ["February 30th, 1990", ["IMPOSSIBLE"]], ["13/45/1990", ["IMPOSSIBLE"]],
    ["June 2006", ["2006-06"]], ["in 2006", ["2006"]], ["I may call you", []], ["I'm 38 years old", []], ["March 14 1988, no, March 15 1988", ["1988-03-14", "1988-03-15"]]] as [string, string[]][])("%s", (t, v) => expect(iso(t)).toEqual(v));
  it("says when the day is missing", () => expect(readDates("June 2006")).toEqual([{ iso: "2006-06", problem: "NO_DAY" }]));
});

describe("digits and email", () => {
  it.each([["(614) 555-0100", "6145550100"], ["six one four, five five five, oh one zero zero", "6145550100"], ["614 555 01 00", "6145550100"], ["six one four triple five 0100", "6145550100"], ["my number", ""]])("%s", (t, v) => expect(readDigits(t)).toBe(v));
  it.each([["It's maria@example.org.", ["maria@example.org"]], ["maria at example dot org", ["maria@example.org"]], ["m dot example at example dot org", ["m.example@example.org"]], ["I'm at home", []]] as [string, string[]][])("%s", (t, v) => expect(readEmails(t)).toEqual(v));
  it.each([["It's six fourteen. Five five five. Zero one zero zero.", "6145550100"], ["six fourteen, five fifty-five, oh one hundred", "6145550100"], ["eight hundred, 555, 0100", "8005550100"], ["614 555 0100", "6145550100"], ["six one four triple five 0100", "6145550100"]])("a phone number the way people say it: %s", (t, v) => expect(readPhoneDigits(t)).toBe(v));
});

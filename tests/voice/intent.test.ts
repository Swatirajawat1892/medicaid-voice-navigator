import { describe, expect, it } from "vitest";
import { syntheticHousehold } from "@forms/ohio-medicaid/2025-11/synthetic-application";
import { callsOff, wantsChange } from "@/core/voice/intent";
import { memoryApplication, talk } from "./talk";

/** TASK-REL-001. Agreeing, confirming and asking for a change are three things, also if all of them say "correct". SYNTHETIC data. */
const CORRECT = { type: "function", name: "correct_answer" };

describe("the words", () => {
  it.each(["Yes, that's correct.", "Correct.", "That is correct.", "Yes, correct, thank you.", "It's correct.", "Everything is correct.", "Yes that's correct my pay is 850", "Correct, that is right.", "correct that is right", "All correct.", "Absolutely correct.", "Yes, that's correct, don't change it.", "No change.", "Nothing to change.", "There is nothing wrong.", "I agree, the address is correct.", "You don't need to fix anything."])("agrees: %s", (s) => expect(wantsChange(s)).toBe(false));
  it.each(["Please correct my pay.", "I need to correct my birthday.", "Correct Daniel's birthday.", "Can you correct that?", "Yes, correct my pay at Sample Bakery.", "Change my address.", "Yes, that's correct, but change my phone number.", "That's not correct, my pay is wrong.", "My pay is not correct.", "Fix the zip code.", "I'd like to update my address.", "Don't change the name, change the birthday.", "Correct it to 900 dollars."])("asks for a change: %s", (s) => expect(wantsChange(s)).toBe(true));
  it.each(["Never mind.", "Forget it.", "Leave it as it is.", "Keep it the way it is.", "Never mind, leave it.", "Cancel that."])("calls it off: %s", (s) => expect(callsOff(s)).toBe(true));
  it.each(["Leave the house number out.", "I keep it in Columbus.", "900 dollars.", "Yes."])("does not call it off: %s", (s) => expect(callsOff(s)).toBe(false));
});

describe("in a conversation", () => {
  async function during(wanted: string, record: "maria" | "lucia" | "job2" | null) {
    const { scenario, ids } = syntheticHousehold(), app = memoryApplication(scenario.state), key = record ? `${ids[record]}/${wanted}` : wanted;
    for (let i = 0; i < 300; i++) {
      const s = app.view().steps.find((x) => !("key" in x && x.key === key));
      if (!s) break;
      const at = "key" in s ? s.key.indexOf("/") : -1;
      app.onScreen(!("key" in s) ? { type: "set_collection", groupId: s.groupId, status: "deferred" } : { type: "set_aside", address: at < 0 ? { fieldId: s.key, recordId: null } : { recordId: s.key.slice(0, at), fieldId: s.key.slice(at + 1) }, as: "deferred" });
    }
    const t = await talk(app);
    expect(t.c.snapshot().key).toBe(key);
    t.speaks();
    return { t, app, ids };
  }
  it.each(["Yes, that's correct.", "Correct.", "Yes, all of that is correct."])("%s while a choice is open forces nothing and offers no correction", async (said) => {
    const { t } = await during("employment.pay_frequency", "job2");
    await t.says(said);
    expect(t.reply.toolChoice).not.toEqual(CORRECT);
    expect(t.reply.tools.map((x) => x.name)).not.toContain("correct_answer");
    expect(t.reply.instructions).not.toContain("may want to change");
  });
  it("as the answer to a yes/no question it is a yes, read back like any other", async () => {
    const { t, app, ids } = await during("person.served_in_military", "lucia");
    await t.says("Yes, that's correct.");
    expect(app.answer("person.served_in_military", ids.lucia)).toMatchObject({ candidate: { value: true }, confirmed: null });
    t.speaks();
    await t.says("Yes, that's correct.");
    expect(app.answer("person.served_in_military", ids.lucia).confirmed?.value).toBe(true);
  });
  it("after a read-back \"that's not correct\" is a no", async () => {
    const { t, app, ids } = await during("person.served_in_military", "lucia");
    await t.says("Yes.");
    t.speaks();
    await t.says("That's not correct.");
    expect(app.answer("person.served_in_military", ids.lucia)).toMatchObject({ candidate: null, confirmed: null });
  });
  it.each(["Please correct my pay at Sample Bakery.", "Yes, that's correct, but change my pay at Sample Bakery.", "My pay at Sample Bakery is not correct."])("%s still goes to that answer", async (said) => {
    const { t, ids } = await during("employment.pay_frequency", "job2");
    await t.says(said);
    expect(t.reply.toolChoice).toEqual(CORRECT);
    expect(t.reply.instructions).toContain(`${ids.job1}/employment.gross_pay`);
  });
  it("a saved \"Yes\" is not a reason to choose an answer", async () => {
    const { t } = await during("employment.pay_frequency", "job2");
    await t.says("Yes, change it.");
    expect(t.reply.toolChoice).not.toEqual(CORRECT);
  });
});

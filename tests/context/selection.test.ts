import { describe, expect, it } from "vitest";
import { MAX_TURNS, refersBack } from "@/core/voice/selection";
import { confirmationPlan } from "@forms/ohio-medicaid/2025-11/confirmation";
import { syntheticHousehold } from "@forms/ohio-medicaid/2025-11/synthetic-application";
import { memoryApplication, talk } from "../voice/talk";
import { goTo } from "../voice/walk";

/** TASK-COST-002. What a reply gets to see in bounded mode. Written before the implementation. SYNTHETIC data. */
const bounded = { context: "bounded" } as const;
type Talk = Awaited<ReturnType<typeof talk>>;
const selected = (t: Talk) => { const s = t.reply.select; if (!s || "whole" in s) throw new Error(`not bounded: ${JSON.stringify(s)}`); return s; };
const seq = (t: Talk) => t.turns.at(-1)!.userTurnSeq;
function saved() {
  const { scenario, ids } = syntheticHousehold();
  return { app: memoryApplication(scenario.state), ids };
}

describe("off by default", () => {
  it("selects nothing, so the provider gets the conversation as before", async () => {
    const t = await talk(memoryApplication(), undefined, { context: "full" });
    t.speaks();
    await t.says("I'm helping someone.");
    expect(t.reply.standalone).toBe(false);
    expect(t.reply.select).toBeUndefined();
    expect(t.reply.instructions).not.toContain("only the parts of the conversation");
  });
});

describe("an ordinary answer", () => {
  it("needs the words just said, and the question from the server", async () => {
    const t = await talk(memoryApplication(), undefined, bounded);
    t.speaks();
    await t.says("I'm helping someone.");
    expect(selected(t)).toEqual({ turns: [1], lastReply: false, toolResults: false });
    expect(t.reply.instructions).toContain("only the parts of the conversation");
    expect(t.reply.instructions).toContain("Question: ");
  });
  it("leaves one given sentence as it was: no conversation at all, and the same instructions as before", async () => {
    const [a, b] = [await talk(memoryApplication(), undefined, bounded), await talk(memoryApplication())];
    expect(a.reply).toEqual(b.reply);
    expect(a.reply.select).toBeUndefined();
  });
});

describe("corrections", () => {
  it("an earlier answer is found in the application, not in the conversation, however long ago it was given", async () => {
    const { app, ids } = saved();
    const t = await talk(app, undefined, bounded);
    for (let i = 0; i < 15; i++) { t.speaks(); await t.says("Skip that for now."); }
    t.speaks();
    await t.says("Change my pay at Sample Bakery to 950 dollars before taxes.");
    expect(t.reply.toolChoice).toEqual({ type: "function", name: "correct_answer" });
    expect(selected(t).turns).toEqual([seq(t)]);
    const key = /- (\S+\/employment\.gross_pay): /.exec(t.reply.instructions)![1]!;
    const before = app.answer("employment.gross_pay", key.split("/")[0]).confirmed;
    expect(before).not.toBeNull();
    const r = await t.calls("correct_answer", { question: key, value: "950" });
    expect(r.ok).toBe(true);
    expect(app.answer("employment.gross_pay", key.split("/")[0]).confirmed).toEqual(before); // until a yes
    expect(ids.maria).toBeTruthy();
  });
  it("\"that last one is wrong\": the answers confirmed most recently are listed, newest first", async () => {
    const t = await talk(memoryApplication(), undefined, bounded);
    await t.tell("I'm helping someone.", "helper");
    await t.plain("No.");
    t.speaks();
    await t.says("Yes, that's correct.");
    t.speaks();
    await t.says("Actually, that last one is wrong.");
    const list = t.reply.instructions.split("Confirmed most recently")[1]!;
    expect(list).toBeDefined();
    expect(list.indexOf("parties.respondent_role")).toBeGreaterThan(list.indexOf("parties."));
    expect(selected(t).lastReply).toBe(true);
  });
  it("a correction split by a pause keeps both parts", async () => {
    const x = await talk(saved().app, undefined, bounded);
    x.speaks();
    await x.says("I need to change my pay at Sample Bakery.");
    const first = seq(x);
    x.speaks({ outcome: "interrupted" });
    await x.says("It's 900 dollars before taxes.");
    expect(selected(x).turns).toEqual([first, first + 1]);
  });
});

describe("several people", () => {
  it("the household and whose question it is come from the application", async () => {
    const { app } = saved();
    const t = await talk(app, undefined, bounded);
    t.speaks();
    await t.says("Change Lucia's birthday.");
    expect(t.reply.instructions).toMatch(/Household: .*Maria.*Lucia/);
    expect(t.reply.instructions).toMatch(/person\.date_of_birth: .*\[Lucia/);
  });
  it("\"the same as Maria's\" never copies a value: it is refused, and the user is asked to say it", async () => {
    const t = await talk(memoryApplication(), undefined, bounded);
    await goTo(t, "applicant.home_address");
    t.speaks();
    await t.says("The same address as Maria.");
    const r = await t.calls("propose_answer", { value: { line1: "100 Sample Street", city: "Columbus", state: "OH", zip: "43004" } });
    expect(r.ok).toBe(false);
    expect(t.app.answer("applicant.home_address").candidate ?? null).toBeNull();
    expect(t.app.answer("applicant.home_address").confirmed).toBeNull();
  });
});

describe("answers over several turns", () => {
  const name = async () => {
    const t = await talk(memoryApplication(), undefined, bounded);
    await goTo(t, "applicant.home_address");
    return t;
  };
  it("a slowly spelled name keeps every turn since the question, also after the read-back was denied", async () => {
    const t = await talk(memoryApplication(), undefined, bounded);
    await t.tell("I'm helping someone.", "helper");
    for (let i = 0; i < 2; i++) { await t.plain("No."); t.speaks(); await t.says("Yes, that's correct."); }
    expect(t.c.step).toMatchObject({ kind: "answer", field: { dataType: "person_name" } });
    t.speaks();
    const from = seq(t) + 1;
    for (const s of ["Surbhi.", "S, U, R,", "B, H, I."]) await t.says(s);
    expect(selected(t).turns).toEqual([from, from + 1, from + 2]);
    const r = await t.calls("propose_answer", { value: "Surbhi" });
    expect(r.ok).toBe(true);
    t.speaks();
    await t.says("No, it's S, U, R, B, H, I.");
    expect(t.reply.standalone).toBe(false);
    expect(selected(t).turns).toEqual(expect.arrayContaining([from, from + 3]));
  });
  it("the parts of an address that were heard are in the context, with what is missing", async () => {
    const t = await name();
    t.speaks();
    await t.says("100 Sample Street, Columbus, Ohio.");
    await t.calls("propose_answer", { value: { line1: "100 Sample Street", city: "Columbus", state: "OH" } });
    expect(t.now()).toContain("ZIP code");
    t.speaks();
    await t.says("What do you have so far?");
    expect(t.reply.instructions).toMatch(/Heard so far, not confirmed: .*100 Sample Street.*Columbus/);
    expect(t.reply.instructions).toContain("Still missing: the ZIP code");
    expect(t.app.answer("applicant.home_address").confirmed).toBeNull();
  });
  it("a ZIP code in two pieces is put together as before", async () => {
    const t = await name();
    t.speaks();
    await t.says("100 Sample Street, Columbus, Ohio.");
    await t.calls("propose_answer", { value: { line1: "100 Sample Street", city: "Columbus", state: "OH" } });
    t.speaks();
    await t.says("43.");
    await t.says("004.");
    expect(t.now()).toContain("Is that right?");
    expect(t.app.answer("applicant.home_address")).toMatchObject({ confirmed: null, candidate: { value: { zip: "43004" } } });
  });
  it("more turns than the limit: the whole conversation, with the reason", async () => {
    const t = await talk(memoryApplication(), undefined, bounded);
    t.speaks();
    for (let i = 0; i <= MAX_TURNS; i++) await t.says("Well, let me think about it.");
    expect(t.reply.select).toEqual({ whole: "too_many_turns" });
  });
  it("an old question that is asked again starts over: turns of the first time do not count", async () => {
    const { app } = saved();
    const t = await talk(app, undefined, bounded);
    const change = async () => { t.speaks(); await t.says("Change my pay at Sample Bakery to 950 dollars before taxes."); const key = /- (\S+\/employment\.gross_pay): /.exec(t.reply.instructions)![1]!; await t.calls("correct_answer", { question: key, value: "950" }); };
    await change();
    t.speaks();
    await t.says("Yes, that's correct.");
    for (let i = 0; i < 12; i++) { t.speaks(); await t.says("Skip that for now."); }
    await change();
    t.speaks();
    await t.says("No, 975 dollars before taxes.");
    expect(t.reply.standalone).toBe(false);
    expect(selected(t).turns.length).toBeLessThanOrEqual(3);
  });
});

describe("words that point back", () => {
  it.each([
    ["What did I say earlier?", "conversation"], ["What did you just say before that?", "conversation"], ["Didn't I already tell you?", "answer"], ["Same as before.", "answer"], ["It's the same one I gave you.", "answer"], ["Like I said.", "answer"],
    ["No.", null], ["Sample Bakery.", null], ["I was working before March.", null], ["900 dollars before taxes.", null], ["What does that mean?", null],
  ])("%s -> %s", (said, kind) => expect(refersBack(said)).toBe(kind));
  it("a question about the conversation itself gets the whole conversation", async () => {
    const t = await talk(memoryApplication(), undefined, bounded);
    t.speaks();
    await t.says("What did I say earlier?");
    expect(t.reply.select).toEqual({ whole: "asks_about_conversation" });
  });
  it("\"same as before\" without anything of that kind in the application: the whole conversation, never a guess", async () => {
    const t = await talk(memoryApplication(), undefined, bounded);
    t.speaks();
    await t.says("Same as before.");
    expect(t.reply.select).toEqual({ whole: "earlier_reference" });
    const before = t.app.s.state.revision;
    expect(t.reply.toolChoice).toBe("auto");
    const r = await t.calls("propose_answer", { value: "helper" });
    expect(r.ok).toBe(false);
    expect(t.app.s.state.revision).toBe(before);
  });
});

describe("confirmation", () => {
  it("what is pending, and that it was cut off, comes from the server; a yes to it confirms nothing", async () => {
    const t = await talk(memoryApplication(), undefined, bounded);
    t.speaks();
    await t.says("I'm helping someone.");
    await t.calls("propose_answer", { value: "helper" });
    t.speaks({ outcome: "interrupted" });
    await t.says("Wait, what was that about the helper thing?");
    expect(t.reply.instructions).toContain("PENDING value");
    expect(t.reply.instructions).toContain("cut off");
    expect(selected(t).lastReply).toBe(true);
    t.speaks({ outcome: "interrupted" });
    await t.says("Yes.");
    expect(t.app.answer("parties.respondent_role").confirmed).toBeNull();
  });
  it("a group: every pending value is listed, and one that is corrected is asked alone", async () => {
    const { scenario, ids } = syntheticHousehold();
    const app = memoryApplication(scenario.state);
    const job = app.onScreen({ type: "add_record", groupId: "employment", parentId: ids.maria }).recordId!;
    const address = { fieldId: "employment.employer_name", recordId: job };
    app.onScreen({ type: "confirm", address, candidateId: app.onScreen({ type: "propose", address, raw: "Green Garden" }).candidateId! });
    const t = await talk(app, confirmationPlan, bounded);
    await goTo(t, `${job}/employment.gross_pay`);
    t.speaks();
    await t.says("900 dollars before taxes.");
    await t.calls("propose_answer", { value: "900" });
    t.speaks();
    await t.says("Every two weeks.");
    await t.calls("propose_answer", { value: "biweekly" });
    t.speaks();
    await t.says("No, it's every week.");
    expect(t.reply.instructions).toContain("900");
    expect(selected(t).turns).toContain(seq(t));
    await t.calls("propose_answer", { value: "weekly" });
    expect(app.answer("employment.gross_pay", job).confirmed).toBeNull();
    expect(app.answer("employment.pay_frequency", job).confirmed).toBeNull();
  });
});

describe("changes from elsewhere", () => {
  it("an edit on screen is in the next context, and an old call is refused", async () => {
    const t = await talk(memoryApplication(), undefined, bounded);
    t.speaks();
    await t.says("I'm helping someone.");
    t.app.onScreen({ type: "set_aside", address: { fieldId: "parties.respondent_role", recordId: null }, as: "deferred" });
    const r = await t.calls("propose_answer", { value: "helper" });
    expect(r).toMatchObject({ ok: false, code: "APPLICATION_CHANGED" });
    expect(t.reply.instructions).toContain("The application was just changed on screen");
    expect(t.app.answer("parties.respondent_role").candidate ?? null).toBeNull();
  });
  it("a stale call does nothing, and the same call twice does it once", async () => {
    const t = await talk(memoryApplication(), undefined, bounded);
    t.speaks();
    await t.says("I'm helping someone.");
    expect(await t.calls("propose_answer", { value: "helper" }, { stale: true, callId: "a" })).toMatchObject({ ok: false, code: "STALE_TURN" });
    expect(await t.calls("propose_answer", { value: "helper" }, { callId: "b" })).toMatchObject({ ok: true, replayed: false });
    const revision = t.app.s.state.revision;
    expect(await t.calls("propose_answer", { value: "helper" }, { callId: "b" })).toMatchObject({ ok: true, replayed: true });
    expect(t.app.s.state.revision).toBe(revision);
  });
  it("a resumed application starts without the earlier call and can still correct it", async () => {
    const { app } = saved();
    const t = await talk(app, undefined, bounded);
    expect(t.reply.standalone).toBe(true);
    t.speaks();
    await t.says("Change Daniel's birthday.");
    expect(t.reply.instructions).toMatch(/person\.date_of_birth: .*\[Daniel/);
    expect(selected(t).turns).toEqual([1]);
  });
});

describe("after a tool call", () => {
  it("a reply in free words gets the turn, the call and its result", async () => {
    const { app } = saved();
    const t = await talk(app, undefined, bounded);
    t.speaks();
    await t.says("Change the birthday.");
    const key = /- (\S+\/person\.date_of_birth): /.exec(t.reply.instructions)![1]!;
    await t.calls("correct_answer", { question: key, value: "1990-01-01" });
    expect(t.reply.standalone).toBe(false);
    expect(selected(t)).toMatchObject({ turns: [1], toolResults: true });
  });
});

describe("what the server adds is limited", () => {
  it("long lists are cut, so the context cannot grow with the application", async () => {
    const { app } = saved();
    const t = await talk(app, undefined, bounded);
    t.speaks();
    await t.says("Actually I already told you, change the date, same as before.");
    expect(t.reply.instructions.length).toBeLessThan(6_000);
    expect(t.reply.instructions.split("\n- ").length).toBeLessThan(45);
  });
  it("other people's answers of the same kind are marked as not being the answer", async () => {
    const t = await talk(memoryApplication(), undefined, bounded);
    await goTo(t, "applicant.home_address");
    await t.tell("100 Sample Street, Columbus, Ohio 43004.", { line1: "100 Sample Street", city: "Columbus", state: "OH", zip: "43004" });
    await goTo(t, "applicant.mailing_address").catch(() => undefined);
    if (t.c.snapshot().key !== "applicant.mailing_address") { // it only applies after a yes
      const address = { fieldId: "applicant.mailing_address_differs", recordId: null };
      t.app.onScreen({ type: "confirm", address, candidateId: t.app.onScreen({ type: "propose", address, raw: true }).candidateId! });
      await t.c.refresh();
      await goTo(t, "applicant.mailing_address");
    }
    t.speaks();
    await t.says("Same as before.");
    expect(t.reply.instructions).toMatch(/They do not answer this question: ask the user to say the answer itself\.\n- applicant\.home_address: .*100 Sample Street/);
    expect((await t.calls("propose_answer", { value: { line1: "100 Sample Street", city: "Columbus", state: "OH", zip: "43004" } })).ok).toBe(false);
    expect(t.app.answer("applicant.mailing_address").confirmed).toBeNull();
  });
});

import { describe, expect, it } from "vitest";
import { partsFromDisplay, readAddress } from "@/core/voice/address";
import { PartsCollector } from "@/core/voice/structured";
import { syntheticHousehold } from "@forms/ohio-medicaid/2025-11/synthetic-application";
import { memoryApplication, talk } from "./talk";
import { goTo } from "./walk";

/** TASK-003D.2. An address is collected part by part; a good part is never asked for twice. SYNTHETIC data. */
const HOME = "applicant.home_address";
const WHOLE = { line1: "100 Sample Street", city: "Columbus", state: "Ohio", zip: "43004" };
const start = async () => {
  const t = await talk();
  await t.tell("I'm the contact person.", "contact_person");
  await goTo(t, HOME);
  t.speaks();
  return t;
};
const value = (t: Awaited<ReturnType<typeof start>>) => t.app.answer(HOME).candidate?.value;

describe("reading what was said", () => {
  it.each([
    ["100 Sample Street, Columbus, Ohio, 43004.", null, { line1: "100 Sample Street", city: "Columbus", state: "OH", zip: "43004" }],
    ["It's one oh one North Sample Avenue apartment two B Columbus Ohio four three oh oh four", null, { line1: "101 North Sample Avenue", unit: "2B", city: "Columbus", state: "OH", zip: "43004" }],
    ["1200 5th Avenue South, Suite 300, Dayton, OH 45402, Montgomery County", null, { line1: "1200 5th Avenue South", unit: "300", city: "Dayton", state: "OH", zip: "45402", county: "Montgomery" }],
    ["100 Ohio Avenue, Columbus, Ohio 43004", null, { line1: "100 Ohio Avenue", city: "Columbus", state: "OH", zip: "43004" }],
    ["100 Sample Street, no apartment, Columbus", null, { line1: "100 Sample Street", unit: null, city: "Columbus" }],
    ["4 3 0 0 4", "zip", { zip: "43004" }], ["43 004", "zip", { zip: "43004" }], ["forty three thousand four", "zip", { zip: "43004" }], ["It's not 43004, it's 43005", "zip", { zip: "43005" }], ["43004, no, 43005", "zip", { zip: "43005" }],
    ["C-O-L-U-M-B-U-S", "city", { city: "Columbus" }], ["It's in New Albany.", "city", { city: "New Albany" }], ["The city is Dublin, not Columbus.", null, { city: "Dublin" }], ["Ohio", "state", { state: "OH" }], ["two B", "unit", { unit: "2B" }], ["The zip code is 43005.", null, { zip: "43005" }],
    ["He is abstract.", null, {}], ["Yes, that's right.", null, {}], ["I don't know.", null, {}], ["I have three children.", null, {}],
  ] as [string, string | null, Record<string, string | null>][])("%s (asked: %s)", (said, asked, want) => {
    expect(Object.fromEntries(Object.entries(readAddress(said, asked)).map(([k, v]) => [k, "value" in v ? v.value : v.problem]))).toEqual(want);
  });
  it("too few digits are a reason, never a ZIP code; nothing is completed", () => {
    expect(readAddress("100 Sample Street, Columbus, Ohio 4304", null).zip).toEqual({ problem: "I heard only four digits for the ZIP code." });
    expect(readAddress("43004 or 43005", "zip").zip).toEqual({ problem: "I heard two different ZIP codes." });
    expect(readAddress("100 Sample Street, Columbus", null)).not.toHaveProperty("state");
  });
  it("the stored form can be taken apart again", () => {
    expect(partsFromDisplay("100 Sample Street, 2B, Columbus, OH 43004, Franklin County")).toEqual({ line1: "100 Sample Street", unit: "2B", city: "Columbus", state: "OH", zip: "43004", county: "Franklin" });
    expect(partsFromDisplay("100 Sample Street, Columbus, OH 43004")).toEqual({ line1: "100 Sample Street", unit: null, city: "Columbus", state: "OH", zip: "43004", county: null });
  });
});

describe("collecting", () => {
  it("everything in one sentence: one read-back, which says what is missing", async () => {
    const t = await start();
    await t.says("100 Sample Street, Columbus, Ohio, 43004.");
    expect(t.reply.toolChoice).toEqual({ type: "function", name: "propose_answer" });
    await t.calls("propose_answer", { value: WHOLE });
    expect(t.now()).toContain("Without an apartment number or a county, I have 100 Sample Street, Columbus, OH 43004. Is that right?");
    t.speaks();
    await t.says("Yes.");
    expect(t.app.answer(HOME).confirmed?.value).toMatchObject({ line1: "100 Sample Street", unit: null, zip: "43004", county: null });
  });
  it("a short ZIP code: the reason and only the ZIP code are asked; the rest stays", async () => {
    const t = await start();
    await t.says("100 Sample Street, Columbus, Ohio, 4304.");
    expect(await t.calls("propose_answer", { value: { ...WHOLE, zip: "43004" } })).toMatchObject({ ok: false, code: "PART_MISSING" }); // the model "completed" it
    expect(t.app.answer(HOME).candidate).toBeNull();
    expect(t.line()).toBe("I heard only four digits for the ZIP code. What is the five-digit ZIP code? You can say it one digit at a time.");
    expect(t.events.at(-2)).toMatchObject({ kind: "structured", status: "collecting", parts: "line1:ok unit:not_said city:ok state:ok zip:missing county:not_said" });
    t.speaks();
    await t.says("4 3 0 0 4.");
    expect(t.reply.toolChoice).toBe("none"); // no further model call was needed
    expect(value(t)).toMatchObject({ line1: "100 Sample Street", city: "Columbus", state: "OH", zip: "43004" });
    expect(JSON.stringify(t.events)).not.toMatch(/43004|Sample|Columbus/);
  });
  it("part by part, with pauses, a spelled city and an apartment", async () => {
    const t = await start();
    await t.says("100 Sample Street, apartment two B.");
    await t.calls("propose_answer", { value: { line1: "100 Sample Street", unit: "2B" } });
    expect(t.line()).toBe("Okay. Which city is that in?");
    t.speaks();
    await t.says("C-O-L-U-M-B-U-S.");
    expect(t.line()).toBe("Okay. Which state is that in?");
    t.speaks();
    await t.says("Ohio.");
    t.speaks();
    await t.says("Four three.");
    expect(t.line()).toContain("I heard only two digits for the ZIP code.");
    t.speaks();
    await t.says("Zero zero four.");
    expect(value(t)).toEqual({ line1: "100 Sample Street", unit: "2B", city: "Columbus", state: "OH", zip: "43004", county: null });
  });
  it("an address that a pause split into two turns is read as one", async () => {
    const t = await start();
    await t.says("100 Sample Street.");
    await t.says("Columbus, Ohio, 43004."); // the reply to the first half was cancelled
    await t.calls("propose_answer", { value: WHOLE });
    expect(value(t)).toMatchObject({ line1: "100 Sample Street", city: "Columbus", zip: "43004" });
  });
  it("a street the model and the server heard differently is asked again, alone", async () => {
    const t = await start();
    await t.says("100 Sample Street, Columbus, Ohio, 43004.");
    await t.calls("propose_answer", { value: { ...WHOLE, line1: "100 Temple Street" } });
    expect(value(t)).toBeUndefined();
    expect(t.line()).toBe("I'm not sure I heard the street address right. What is the street address, starting with the house number?");
    t.speaks();
    await t.says("100 Sample Street.");
    expect(value(t)).toMatchObject(({ line1: "100 Sample Street", zip: "43004" }));
  });
  it("parts the model adds without hearing them are ignored", async () => {
    const t = await start();
    await t.says("100 Sample Street, Columbus.");
    await t.calls("propose_answer", { value: { ...WHOLE, unit: "4", county: "Franklin" } });
    expect(t.line()).toContain("Which state is that in?");
    t.speaks();
    await t.says("Ohio.");
    t.speaks();
    await t.says("43004.");
    expect(value(t)).toMatchObject({ unit: null, county: null });
  });
  it("a part that keeps failing is offered for the screen, then left; nothing incomplete is recorded", async () => {
    const t = await start();
    await t.says("100 Sample Street, Columbus, Ohio.");
    await t.calls("propose_answer", { value: { line1: "100 Sample Street", city: "Columbus", state: "OH" } });
    const said: string[] = [];
    for (let i = 0; i < 6 && t.c.snapshot().key === HOME; i++) {
      t.speaks();
      await t.says("Four three zero.");
      said.push(t.now());
    }
    expect(said[1]).toMatch(/type it on screen/);
    expect(t.c.snapshot().key).not.toBe(HOME);
    expect(t.app.answer(HOME)).toMatchObject({ confirmed: null, candidate: null });
  });
  it("belongs to one question of one person: another address starts empty", async () => {
    const { scenario, ids } = syntheticHousehold();
    const app = memoryApplication(scenario.state);
    for (const recordId of [ids.daniel, ids.lucia]) {
      const address = { fieldId: "person.lives_with_person_1", recordId };
      const p = app.onScreen({ type: "propose", address, raw: "no" });
      app.onScreen({ type: "confirm", address, candidateId: p.candidateId! });
    }
    const t = await goTo(await talk(app), `${ids.daniel}/person.other_address`);
    t.speaks();
    await t.says("7 Test Road, Dayton.");
    await t.calls("propose_answer", { value: { line1: "7 Test Road", city: "Dayton" } });
    expect(t.line()).toBe("Okay. For Daniel: Which state is that in?");
    await goTo(t, `${ids.lucia}/person.other_address`);
    t.speaks();
    await t.says("Ohio 43004.");
    await t.calls("propose_answer", { value: { state: "OH", zip: "43004" } });
    expect(t.line()).toContain("What is the street address");
    expect(app.answer("person.other_address", ids.lucia).candidate).toBeNull();
  });
});

describe("correcting one part", () => {
  const readBack = async () => {
    const t = await start();
    await t.says("100 Sample Street, Columbus, Ohio, 43004.");
    await t.calls("propose_answer", { value: WHOLE });
    t.speaks();
    return t;
  };
  it.each([["No, the zip code is 43005.", { zip: "43005" }], ["Yes, but the zip code is 43005.", { zip: "43005" }], ["It's apartment 2B.", { unit: "2B" }], ["The city is Dublin, not Columbus.", { city: "Dublin" }]] as [string, object][])("%s changes only that part, and the whole address is read again", async (said, change) => {
    const t = await readBack();
    await t.says(said);
    expect(value(t)).toEqual({ line1: "100 Sample Street", unit: null, city: "Columbus", state: "OH", zip: "43004", county: null, ...change });
    expect(t.app.answer(HOME).confirmed).toBeNull();
    expect(t.now()).toMatch(/Is that right\?/);
    t.speaks();
    await t.says("Yes.");
    expect(t.app.answer(HOME).confirmed?.value).toMatchObject(change);
  });
  it("naming the part, or a plain no, asks only for what is wrong", async () => {
    const t = await readBack();
    await t.says("No, the street is wrong.");
    expect(t.line()).toBe("Sorry about that. What is the street address, starting with the house number?");
    t.speaks();
    await t.says("101 Sample Street.");
    expect(value(t)).toMatchObject({ line1: "101 Sample Street", zip: "43004" });
    const u = await readBack();
    await u.says("No.");
    expect(u.line()).toBe("Sorry about that. Which part is wrong: the street, the apartment, the city, the state or the ZIP code?");
    u.speaks();
    await u.says("The zip code.");
    expect(u.line()).toContain("What is the five-digit ZIP code?");
    u.speaks();
    await u.says("43005.");
    expect(value(u)).toMatchObject({ line1: "100 Sample Street", zip: "43005" });
  });
  it("a confirmed address: only the new part is said, the old address stays until the new one is confirmed", async () => {
    const t = await readBack();
    await t.says("Yes.");
    await t.says("I need to change my zip code to 43005.");
    expect(await t.calls("correct_answer", { question: HOME, value: { zip: "43005" } })).toMatchObject({ ok: true });
    expect(t.app.answer(HOME)).toMatchObject({ confirmed: { value: { zip: "43004" } }, candidate: { value: { line1: "100 Sample Street", zip: "43005" } } });
    t.speaks();
    await t.says("Yes.");
    expect(t.app.answer(HOME).confirmed?.value).toMatchObject({ zip: "43005" });
  });
  it("the whole address said again with a ZIP code that is too short never falls back to the old, wrong one (live evaluation)", async () => {
    const t = await start();
    await t.says("100 Sample Street, Columbus, Ohio 43000.");
    await t.calls("propose_answer", { value: { ...WHOLE, zip: "43000" } });
    t.speaks();
    await t.says("No.");
    t.speaks();
    await t.says("100 Sample Street, Columbus, Ohio, 4304.");
    expect(t.line()).toContain("I heard only four digits for the ZIP code. What is the five-digit ZIP code?");
    t.speaks();
    await t.says("Four three zero zero four.");
    expect(value(t)).toMatchObject({ zip: "43004" });
    expect(t.events.filter((e) => e.kind === "confirmation")).toHaveLength(1); // each reply is judged once
  });
  it("a doubtful digit in a correction is asked again", async () => {
    const t = await readBack();
    await t.says("No, the zip code is 43005.", { "43005": 0.05 });
    expect(value(t)).toMatchObject({ zip: "43004" });
    expect(t.line()).toContain("I'm not sure I heard the ZIP code right.");
    expect(t.app.answer(HOME).confirmed).toBeNull();
  });
});

describe("the collector itself knows nothing about addresses", () => {
  it("works for any parts", () => {
    const c = new PartsCollector([{ key: "area", name: "the area code", ask: "?", required: true, words: ["area code"] }, { key: "number", name: "the number", ask: "?", required: true, words: ["number"] }, { key: "extension", name: "the extension", ask: "?", required: false, words: ["extension"] }]);
    expect(c.apply({ area: { value: "614" }, number: { problem: "too short" } }, 1)).toEqual({ changed: ["area"], problem: { key: "number", say: "too short" } });
    expect(c.missing()?.key).toBe("number");
    c.apply({ number: { value: "5550100" }, area: { value: "937" }, extension: { value: null } }, 2);
    expect([c.missing(), c.value(), c.completion()]).toEqual([null, { area: "937", number: "5550100" }, "area:ok number:ok extension:none"]);
  });
});

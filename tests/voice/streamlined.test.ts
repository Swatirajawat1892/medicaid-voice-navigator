import { describe, expect, it } from "vitest";
import { confirmationPlan, READ_BACK_ALWAYS } from "@forms/ohio-medicaid/2025-11/confirmation";
import type { ConfirmationPlan } from "@/core/voice/policy";
import { memoryApplication, talk } from "./talk";

/**
 * Streamlined yes/no (VOICE_YES_NO=answer). Manual call of 2026-12-22: eight
 * yes/no answers each needed a read-back and a second yes, two of them twice.
 * SYNTHETIC data; the assistant is scripted, the form engine is real.
 */
const STREAMLINED: ConfirmationPlan = { ...confirmationPlan, streamline: { except: READ_BACK_ALWAYS } };
const HOMELESS = "applicant.is_homeless";

/** Walks to a question by answering what comes before it on screen. */
async function at(t: Awaited<ReturnType<typeof talk>>, key: string) {
  for (let i = 0; i < 40 && t.c.snapshot().key !== key; i++) {
    const s = t.c.step;
    if (s.kind === "done") throw new Error(`never reached ${key}`);
    t.app.onScreen("field" in s ? { type: "set_aside", address: s.field.address, as: "deferred" } : { type: "set_collection", groupId: s.group.groupId, status: "deferred" });
    await t.c.refresh();
  }
  await t.repeats();
  return t;
}

describe("streamlined yes/no", () => {
  it("a clear no to an ordinary yes/no question is saved at once, without a read-back", async () => {
    const t = await at(await talk(memoryApplication(), STREAMLINED), HOMELESS);
    await t.plain("No.");
    expect(t.app.answer(HOMELESS)).toMatchObject({ status: "confirmed", confirmed: { value: false, provenance: { source: "user_statement" } } });
    expect(t.c.snapshot().key).not.toBe(HOMELESS);
    expect(t.reply.instructions).toMatch(/CONFIRMED and saved/);
    expect(t.events).toContainEqual(expect.objectContaining({ kind: "confirmation", code: "AFFIRMED", reason: "answer_itself", fieldId: HOMELESS }));
  });
  it("a yes with more words, recorded by the model, is saved the same way", async () => {
    const t = await at(await talk(memoryApplication(), STREAMLINED), "applicant.mailing_address_differs");
    t.speaks();
    await t.says("Yes, it is different.");
    expect(await t.calls("propose_answer", { value: true })).toMatchObject({ ok: true, output: { status: "confirmed and saved" } });
    expect(t.app.answer("applicant.mailing_address_differs")).toMatchObject({ status: "confirmed", confirmed: { value: true } });
  });
  it("without the setting every yes/no is read back, as before", async () => {
    const t = await at(await talk(memoryApplication(), confirmationPlan), HOMELESS);
    await t.plain("No.");
    expect(t.app.answer(HOMELESS)).toMatchObject({ status: "proposed", confirmed: null });
  });
  it("who is who, authorizations and attestations are always read back", async () => {
    const t = await talk(memoryApplication(), STREAMLINED);
    await t.tell("I'm the contact person.", "contact_person");
    await t.plain("Yes.");
    expect(t.app.answer("parties.contact_is_person_1")).toMatchObject({ status: "proposed", confirmed: null });
    expect(READ_BACK_ALWAYS).toEqual(expect.arrayContaining(["parties.wants_authorized_representative", "person.is_us_citizen_or_national", "person.is_pregnant", "person.wants_health_coverage"]));
  });
  it("doubtful words, a hedge or no question asked: nothing is confirmed", async () => {
    const doubtful = await at(await talk(memoryApplication(), STREAMLINED), HOMELESS);
    doubtful.speaks();
    await doubtful.says("No.", { No: 0.05 });
    expect(doubtful.app.answer(HOMELESS).confirmed).toBeNull();

    const hedge = await at(await talk(memoryApplication(), STREAMLINED), HOMELESS);
    hedge.speaks();
    await hedge.says("I think so, maybe.");
    expect(await hedge.calls("propose_answer", { value: true })).toMatchObject({ ok: false });
    expect(hedge.app.answer(HOMELESS).confirmed).toBeNull();
  });
  it("changing a confirmed yes/no answer is still read back and confirmed", async () => {
    const t = await at(await talk(memoryApplication(), STREAMLINED), HOMELESS);
    await t.plain("No.");
    expect(t.app.answer(HOMELESS).confirmed).toMatchObject({ value: false });
    t.speaks();
    await t.says("Actually, I need to change the homeless answer to yes.");
    await t.calls("correct_answer", { question: HOMELESS, value: true });
    expect(t.app.answer(HOMELESS)).toMatchObject({ confirmed: { value: false } });
  });
});

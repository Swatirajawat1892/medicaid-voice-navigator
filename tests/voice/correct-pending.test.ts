import { describe, expect, it } from "vitest";
import { confirmationPlan } from "@forms/ohio-medicaid/2025-11/confirmation";
import { CONTEXT_MODES } from "@/core/voice/selection";
import { simulatedCall } from "../context/simulated-call";
import { memoryApplication } from "./talk";

/**
 * Manual call of 2026-12-23 (session vs_9d520db8): the first name was a candidate waiting for the name group's
 * read-back, the middle name was asked, and "No, the spelling misses the starting S. It is S-H-W-E-T-A." was
 * recorded as the middle name. The provider is MOCKED; controller, input gate, conversation and form engine
 * are real. The words are those of the call; SYNTHETIC data.
 */
type App = ReturnType<typeof memoryApplication>;
const at = (fieldId: string) => ({ fieldId, recordId: null });
const put = (app: App, fieldId: string, raw: unknown) => app.onScreen({ type: "confirm", address: at(fieldId), candidateId: app.onScreen({ type: "propose", address: at(fieldId), raw }).candidateId! });
function contact() {
  const app = memoryApplication();
  put(app, "parties.respondent_role", "contact_person");
  put(app, "parties.contact_is_person_1", true);
  put(app, "parties.wants_authorized_representative", false);
  return app;
}
const UNSURE = 0.1;

describe.each(CONTEXT_MODES)("a correction of the answer just given (context: %s)", (context) => {
  async function toTheMiddleName() {
    const app = contact(), t = await simulatedCall({ context, app, plan: confirmationPlan });
    expect(t.conversation.snapshot().key).toBe("applicant.first_name");
    await t.replies(t.line());
    await t.says("ta", { p: UNSURE });
    await t.replies(t.line());
    await t.says("H-W-E-T-A Shweta.");
    if (t.last().toolChoice !== "none") await t.replies(null, { tool: ["propose_answer", { value: "Hweta" }] });
    expect(app.answer("applicant.first_name")).toMatchObject({ status: "proposed", candidate: { value: "Hweta" } });
    await t.replies(t.line());
    expect(t.conversation.snapshot().key).toBe("applicant.middle_name");
    return { app, t };
  }

  it("\"the spelling misses the starting S\" changes the first name, is read back on its own, and then the middle name is asked", async () => {
    const { app, t } = await toTheMiddleName();
    await t.says("No, the spelling misses the starting S. It is S-H-W-E-T-A.");
    // Whatever the model calls it, the open question is now the first name.
    expect(t.conversation.snapshot().key).toBe("applicant.first_name");
    if (t.last().toolChoice !== "none") await t.replies(null, { tool: ["propose_answer", { value: "Shweta" }] });
    expect(app.answer("applicant.first_name")).toMatchObject({ status: "proposed", candidate: { value: "Shweta" } });
    expect(app.answer("applicant.middle_name")).toMatchObject({ status: "unanswered", candidate: null, confirmed: null });
    expect(t.line()).toMatch(/Shweta.*S-H-W-E-T-A.*right\?/);
    await t.replies(t.line());
    await t.says("Yes.");
    expect(app.answer("applicant.first_name")).toMatchObject({ status: "confirmed", confirmed: { value: "Shweta" } });
    expect(t.line()).toMatch(/middle name/i);
    expect(app.answer("applicant.middle_name").confirmed).toBeNull();
  });

  it("an answer to the middle-name question stays there: \"I don't have a middle name\", \"my middle name is Ann\"", async () => {
    const { app, t } = await toTheMiddleName();
    await t.says("No, I don't have a middle name.");
    if (t.last().toolChoice !== "none") await t.replies(null, { tool: ["defer_question", { as: "blank" }] });
    expect(app.answer("applicant.first_name")).toMatchObject({ candidate: { value: "Hweta" } });
    expect(app.answer("applicant.middle_name").status).toBe("declined");

    const again = await toTheMiddleName();
    await again.t.says("My middle name is Ann.");
    expect(again.t.conversation.snapshot().key).toBe("applicant.middle_name");
  });

  it("words that name both answers are asked about, nothing is written", async () => {
    const { app, t } = await toTheMiddleName();
    const before = app.s.state.revision;
    await t.says("What you have recorded for the middle name should be the first name.");
    expect(t.line()).toMatch(/Which one should I change: the first name or the middle name\?/);
    expect(app.s.state.revision).toBe(before);
  });
});

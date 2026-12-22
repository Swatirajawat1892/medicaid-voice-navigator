import { describe, expect, it } from "vitest";
import { CONTEXT_MODES } from "@/core/voice/selection";
import { simulatedCall } from "../context/simulated-call";
import { memoryApplication } from "./talk";

/**
 * Manual call of 2026-12-22: the caller paused in the middle of the phone number, the assistant
 * started to reply and was cut off, and the number was refused twice. A reply now waits a moment
 * for the rest of a phone number or email address. The provider is MOCKED; controller,
 * input gate and conversation are real. SYNTHETIC data.
 */
type App = ReturnType<typeof memoryApplication>;
const addressOf = (key: string) => { const i = key.indexOf("/"); return i < 0 ? { fieldId: key, recordId: null } : { recordId: key.slice(0, i), fieldId: key.slice(i + 1) }; };
function only(app: App, key: string) {
  for (let i = 0; i < 300; i++) {
    const s = app.view().steps.find((x) => !("key" in x && x.key === key));
    if (!s) return app;
    app.onScreen("key" in s ? (s.kind === "review" ? { type: "reaffirm", address: addressOf(s.key) } : { type: "set_aside", address: addressOf(s.key), as: "deferred" }) : { type: "set_collection", groupId: s.groupId, status: "deferred" });
  }
  return app;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const HOLD = 40;

describe.each(CONTEXT_MODES)("a pause in the middle of an answer (context: %s)", (context) => {
  it("half a phone number: the reply waits, the rest joins it, and the whole number is grounded", async () => {
    const app = only(memoryApplication(), "applicant.phone"), t = await simulatedCall({ context, app, holdMs: HOLD });
    await t.replies(t.line());
    const before = t.requests.length;
    await t.says("Six one four, five five five,");
    expect(t.requests.length).toBe(before);
    expect(t.timeline("response_held")).toHaveLength(1);
    await t.says("zero one zero zero.");
    expect(t.requests.length).toBe(before + 1);
    await t.replies(null, { tool: ["propose_answer", { value: "6145550100" }] });
    expect(app.answer("applicant.phone")).toMatchObject({ status: "proposed", candidate: { value: expect.stringContaining("6145550100") } });
  });
  it("nothing more comes: after the wait the reply is sent", async () => {
    const app = only(memoryApplication(), "applicant.phone"), t = await simulatedCall({ context, app, holdMs: HOLD });
    await t.replies(t.line());
    const before = t.requests.length;
    await t.says("Six one four, five five five.");
    expect(t.requests.length).toBe(before);
    await sleep(HOLD * 3);
    await t.c.idle();
    expect(t.requests.length).toBe(before + 1);
  });
  it("a whole number, a question or a skip is answered at once", async () => {
    for (const said of ["614 555 0100.", "What number do you mean?", "I don't have one."]) {
      const app = only(memoryApplication(), "applicant.phone"), t = await simulatedCall({ context, app, holdMs: 60_000 });
      await t.replies(t.line());
      const before = t.requests.length;
      await t.says(said);
      expect(t.requests.length, said).toBe(before + 1);
      expect(t.timeline("response_held"), said).toHaveLength(0);
    }
  });
  it("an email address that stops before the domain waits too, and is read as one", async () => {
    const app = memoryApplication();
    // The email question applies only after "yes" to wanting email.
    app.onScreen({ type: "confirm", address: addressOf("applicant.wants_email"), candidateId: app.onScreen({ type: "propose", address: addressOf("applicant.wants_email"), raw: true }).candidateId! });
    only(app, "applicant.email");
    const t = await simulatedCall({ context, app, holdMs: HOLD });
    expect(t.conversation.snapshot().key).toBe("applicant.email");
    await t.replies(t.line());
    const before = t.requests.length;
    await t.says("s one smith");
    expect(t.requests.length).toBe(before);
    await t.says("at example dot org.");
    expect(t.requests.length).toBe(before + 1);
    await t.replies(null, { tool: ["propose_answer", { value: "s1smith@example.org" }] });
    expect(app.answer("applicant.email")).toMatchObject({ candidate: { value: "s1smith@example.org" } });
  });
});

import { describe, expect, it, vi } from "vitest";
import { ApplicationConversation } from "@/core/voice/conversation";
import { APPLICATION_TOOLS } from "@/core/voice/tools";
import { ohioMedicaidRegistry as registry } from "@forms/ohio-medicaid/2025-11";
import { spokenChoices } from "@forms/ohio-medicaid/2025-11/voice";
import { memoryApplication } from "./voice/talk";

const app = memoryApplication();
vi.mock("@/server/applications/voice-runtime", () => ({
  applicationAccess: undefined,
  openSandboxConversation: async () => ({ applicationId: "sandbox", conversation: await ApplicationConversation.open({ registry, port: app.port, phrases: spokenChoices, record: () => undefined, commandId: (a) => `c:${a}` }) }),
}));
const { chatMessages, savedApplicationTools: tools } = await import("@/mastra/tools/saved-application-tools");

/** The Mastra adapter: same tools and rules as voice, driven by chat messages. */
describe("saved-application tools for the Mastra agent", () => {
  const history: { role: string; content: string }[] = [];
  let n = 0;
  const run = (name: keyof typeof tools, input: unknown) => (tools[name] as unknown as { execute: (i: unknown, c: unknown) => Promise<Record<string, unknown>> }).execute(input, { agent: { toolCallId: `t${++n}`, runId: "r", messages: [...history] } });
  const user = (content: string) => history.push({ role: "user", content });
  const assistant = (content: string) => history.push({ role: "assistant", content });

  it("has exactly the shared tools", () => expect(Object.keys(tools).sort()).toEqual(Object.keys(APPLICATION_TOOLS).sort()));
  it("refuses a call without a conversation", async () => {
    expect(await (tools.propose_answer as unknown as { execute: (i: unknown, c: unknown) => Promise<unknown> }).execute({ value: "helper" }, {})).toMatchObject({ code: "AGENT_CONTEXT_REQUIRED" });
  });
  it("proposes from the user's message, and confirms only after the value was shown and the user said yes", async () => {
    user("Hi");
    expect(await run("get_current_question", {})).toMatchObject({ ok: true, kind: "answer" });
    assistant("Are you the contact person, an authorized representative, or someone helping?");
    user("I'm helping someone.");
    await run("get_current_question", {});
    const p = await run("propose_answer", { value: "helper" });
    expect(p).toMatchObject({ ok: true, candidate_id: expect.any(String) });
    expect(await run("confirm_answer", { candidate_id: p.candidate_id })).toMatchObject({ ok: false }); // not shown yet
    assistant("I have Someone helping. Is that right?");
    user("What does that mean?");
    expect(await run("confirm_answer", { candidate_id: p.candidate_id })).toMatchObject({ ok: false });
    assistant("It means you assist the applicant. I have Someone helping. Is that right?");
    user("Yes, that's correct.");
    expect(await run("confirm_answer", { candidate_id: p.candidate_id })).toMatchObject({ ok: true });
    expect(app.answer("parties.respondent_role")).toMatchObject({ status: "confirmed", confirmed: { value: "helper" } });
  });
  it("reads the message shapes Mastra uses", () => {
    expect(chatMessages([{ role: "user", content: [{ type: "text", text: "a" }] }, { role: "assistant", content: { parts: [{ type: "text", text: "b" }, { type: "tool-call" }] } }, { role: "system", content: "c" }, { role: "user", content: "" }])).toEqual([{ role: "user", text: "a" }, { role: "assistant", text: "b" }]);
    expect(chatMessages(null)).toEqual([]);
  });
});

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createDemoApplication } from "@/demo/application";
import * as shim from "@/demo/browser-crypto";
import { CHAPTERS } from "@/demo/chapters";
import { SimulatedCall } from "@/demo/simulated-call";
import { SYNTHETIC_AS_OF } from "@forms/ohio-medicaid/2025-11/synthetic-application";

/**
 * The demo's call: real controller, conversation and form engine; mocked
 * provider and caller. Demo time does not pass here. This shows that the demo
 * follows the rules, not how the real provider behaves.
 */
type Id = (typeof CHAPTERS)[number]["id"];
async function play(id: Id, until: (said: string[], call: SimulatedCall) => boolean, o: { closed?: boolean } = {}) {
  const chapter = CHAPTERS.find((c) => c.id === id)!;
  const app = createDemoApplication(chapter.start(), SYNTHETIC_AS_OF);
  const said: string[] = [];
  const call = await SimulatedCall.start({
    app, persona: chapter.persona(), onAudible: () => undefined, onChange: () => undefined, sleep: () => new Promise((r) => setTimeout(r, 0)),
    onEvent: (e) => { if (e.type === "response.output_audio_transcript.done") said.push(`A: ${e.transcript}`); if (e.type === "conversation.item.input_audio_transcription.completed") said.push(`U: ${e.transcript}`); },
  });
  if (o.closed) call.setMicrophone(false);
  const wait = async (done: () => boolean) => { for (let i = 0; i < 3000 && !done(); i++) await new Promise((r) => setTimeout(r, 1)); if (!done()) throw new Error(`never happened. Said: ${said.slice(-4).join(" | ")}`); await call.controller.idle(); };
  await wait(() => until(said, call));
  const view = () => app.port.load();
  const field = async (key: string) => { const v = await view(); return [...v.sections.flatMap((s) => s.fields), ...v.sections.flatMap((s) => s.groups).flatMap((g) => g.records).flatMap((r) => r.fields)].find((f) => f.key === key)!; };
  return { app, said, call, wait, view, field };
}
const last = (s: string[]) => s.at(-1) ?? "";

describe("simulated demo", () => {
  it("starts an application and confirms the parts of a name together, only after the yes", async () => {
    const t = await play("start", (s) => last(s).includes("first name Maria"), { closed: false });
    expect(last(t.said)).toBe("A: I have: first name Maria, spelled M-A-R-I-A; and last name Example, spelled E-X-A-M-P-L-E. Is that right?");
    expect(await t.field("applicant.first_name")).toMatchObject({ state: "pending", confirmed: null });
    await t.wait(() => last(t.said).includes("suffix"));
    expect(await t.field("applicant.first_name")).toMatchObject({ state: "confirmed", confirmed: "Maria" });
    expect(await t.field("applicant.last_name")).toMatchObject({ confirmed: "Example" });
    t.call.end();
  });
  it("is the same every time", async () => {
    const run = async () => { const t = await play("start", (s) => s.length >= 30); t.call.end(); return t.said.slice(0, 30); };
    expect(await run()).toEqual(await run());
  });
  it("changes to the person who was asked for; nobody else's answers change", async () => {
    const t = await play("household", (s) => last(s).includes("Daniel"));
    const daniel = async () => JSON.stringify((await t.view()).sections.flatMap((s) => s.groups).flatMap((g) => g.records).find((r) => r.label === "Daniel")!.fields.map((f) => [f.key, f.confirmed, f.pending, f.state]));
    const before = await daniel();
    await t.wait(() => last(t.said).includes("live at the same address"));
    expect(t.said).toContain("U: Can we do Lucia's questions first?");
    const lucia = (await t.view()).people.find((p) => p.label === "Lucia")!.recordId;
    expect(await t.field(`${lucia}/person.date_of_birth`)).toMatchObject({ confirmed: "11/20/2016" });
    expect(await daniel()).toBe(before);
    t.call.end();
  });
  it("a yes to an outdated read-back confirms nothing: after a change by hand it is asked again", async () => {
    const t = await play("pay", (s) => last(s).includes("pay of $850"));
    t.call.setMicrophone(false); // the caller waits with the answer
    const pay = (await t.view()).sections.flatMap((s) => s.groups).find((g) => g.groupId === "employment")!.records[0]!.fields.find((f) => f.address.fieldId === "employment.gross_pay")!;
    const v = await t.view();
    expect((await t.app.store.execute({ type: "propose", address: pay.address, raw: { amount: "900", basis: "gross" } }, v.revision)).ok).toBe(true);
    const count = t.said.length;
    t.call.setMicrophone(true);
    await t.wait(() => t.said.slice(count).some((x) => x.startsWith("A:") && x.includes("$900")));
    expect(t.said.slice(count)[0]).toBe("U: Yes, that's right.");
    expect(await t.field(pay.key)).toMatchObject({ confirmed: null, pending: { display: "$900.00 gross" } });
    await t.wait(() => last(t.said).includes("another job"));
    expect(await t.field(pay.key)).toMatchObject({ confirmed: "$900.00 gross" });
    t.call.end();
  });
  it("a correction on the form does not disturb the conversation, and is kept", async () => {
    const t = await play("start", (s) => last(s).includes("suffix"));
    const address = { fieldId: "applicant.last_name", recordId: null };
    const p = await t.app.store.execute({ type: "propose", address, raw: "Sample" }, (await t.view()).revision);
    expect(await t.field("applicant.last_name")).toMatchObject({ confirmed: "Example", pending: { display: "Sample" } });
    await t.app.store.execute({ type: "confirm", address, candidateId: p.ok ? p.candidateId! : "" }, p.view.revision);
    await t.call.applicationChanged();
    await t.wait(() => last(t.said).includes("home address"));
    expect(await t.field("applicant.last_name")).toMatchObject({ confirmed: "Sample", pending: null });
    t.call.end();
  });
  it("with the microphone closed the caller waits, and nothing happens after the end", async () => {
    const t = await play("start", (s) => s.length === 1, { closed: true });
    await new Promise((r) => setTimeout(r, 60));
    expect(t.said).toHaveLength(1);
    t.call.setMicrophone(true);
    await t.wait(() => t.said.length >= 3);
    t.call.end();
    const n = t.said.length;
    await new Promise((r) => setTimeout(r, 60));
    expect(t.said).toHaveLength(n);
  });
  it("every part can be played until it has nothing to ask, without getting stuck", async () => {
    for (const id of ["pay", "review"] as const) (await play(id, (_, c) => c.conversation.step.kind === "done")).call.end();
  }, 30_000);
  it("says what it is, is never called saved, and has no way to reach a server", async () => {
    expect(createDemoApplication(CHAPTERS[0]!.start(), SYNTHETIC_AS_OF).store.durable).toBe(false);
    for (const f of ["src/demo/simulated-call.ts", "src/demo/application.ts", "src/demo/persona.ts", "src/demo/chapters.ts", "src/components/demo/use-demo-session.ts", "src/components/demo/DemoApp.tsx"]) expect(readFileSync(f, "utf8"), f).not.toMatch(/fetch\(|WebSocket|RTCPeerConnection|getUserMedia|server-store/);
    expect(readFileSync("src/components/demo/DemoApp.tsx", "utf8")).toMatch(/Simulated demo\.<\/strong> No AI, no microphone, no sound\./);
  });
  it("the browser's stand-in for node:crypto offers random IDs and nothing else", () => expect(Object.keys(shim)).toEqual(["randomUUID"]));
});

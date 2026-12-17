// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApplicationShell } from "@/components/application/ApplicationApp";
import { type ApplicationStore, createInMemoryStore } from "@/core/application/store";
import type { FormState } from "@/core/form-engine";
import { ohioMedicaidRegistry as reg } from "@forms/ohio-medicaid/2025-11";
import { scenario, syntheticHousehold, SYNTHETIC_AS_OF } from "@forms/ohio-medicaid/2025-11/synthetic-application";

/** Conversation and form side by side. The voice connection is simulated; store, commands and form are real. */
const voice = vi.hoisted(() => ({ current: {} as Record<string, unknown>, mounted: 0 }));
vi.mock("@/components/voice/use-voice-session", () => ({ openApplicationSession: vi.fn(), useVoiceSession: () => voice.current }));

const spies = () => ({ bindAudio: () => undefined, start: vi.fn(), stop: vi.fn(() => Promise.resolve()), toggleMute: vi.fn(), pause: vi.fn(), resume: vi.fn(), interrupt: vi.fn(() => Promise.resolve()), applicationChanged: vi.fn(() => Promise.resolve()), repeatQuestion: vi.fn(() => Promise.resolve()), toggleHoldToTalk: vi.fn(), talk: vi.fn() });
let fns: ReturnType<typeof spies>;
const session = (conversation: object | null, o: object = {}) => ({
  ...fns, phase: "connected", error: null, muted: false, paused: false, userSpeaking: false, modelAudioStreaming: false, playbackAudible: false, captions: { captions: [] }, holdToTalk: false, talking: false, turns: {},
  snapshot: conversation && { session: { status: "connected", endReason: null }, inputTurns: [], conversation: { revision: 0, kind: "answer", key: null, listId: null, prompt: "?", personId: null, readBack: null, saving: "ok", started: true, ...conversation } }, ...o,
});
let store: ApplicationStore;
beforeEach(() => { fns = spies(); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

const open = async (initial: FormState | undefined, first: object) => {
  store = { ...createInMemoryStore(reg, { asOf: SYNTHETIC_AS_OF, ...(initial ? { initial } : {}) }), durable: true };
  voice.current = first as Record<string, unknown>;
  const view = render(<ApplicationShell store={store} voiceFor="app-1" />);
  await screen.findByRole("heading", { level: 1, hidden: true });
  return { says: async (next: object) => { voice.current = next as Record<string, unknown>; await act(async () => { view.rerender(<ApplicationShell store={store} voiceFor="app-1" />); }); } };
};
const main = () => within(screen.getByRole("main"));
const panel = () => within(screen.getByRole("region", { name: "Voice assistant" }));
const asking = () => [...document.querySelectorAll<HTMLElement>(".row.asking")].map((x) => x.dataset.key);
const row = (key: string) => [...document.querySelectorAll<HTMLElement>("[data-key]")].find((x) => x.dataset.key === key)!;
const settle = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });

describe("the form follows the conversation", () => {
  it("opens the section and the person that are asked about, and marks the question", async () => {
    const { scenario: s, ids } = syntheticHousehold();
    const { says } = await open(s.state, session({ key: "applicant.middle_name", revision: s.state.revision }));
    expect(asking()).toEqual(["applicant.middle_name"]);
    await says(session({ key: `${ids.lucia}/person.is_pregnant`, personId: ids.lucia, revision: s.state.revision }));
    expect(asking()).toEqual([`${ids.lucia}/person.is_pregnant`]);
    expect(main().getByRole("heading", { level: 3, name: /^Lucia/ })).toBeTruthy();
    expect(main().queryByRole("heading", { level: 3, name: /^Daniel/ })).toBeNull(); // nobody else's answers in view
    expect(main().getByRole("button", { name: /^Lucia/, pressed: true })).toBeTruthy();
    expect(panel().getByText("Lucia")).toBeTruthy();
  });
  it("shows an answer as pending until the application says it is confirmed", async () => {
    const address = { fieldId: "applicant.first_name", recordId: null };
    const s = scenario(reg).setAll(null, { "parties.respondent_role": "contact_person", "parties.contact_is_person_1": true, "parties.wants_authorized_representative": false });
    const { says } = await open(s.state, session({ key: "applicant.first_name", revision: 6 }));
    const p = await store.execute({ type: "propose", address, raw: "Maria" }, s.state.revision);
    await says(session({ kind: "confirm", key: "applicant.first_name", readBack: "delivered", revision: p.view.revision }));
    await waitFor(() => expect(row("applicant.first_name").textContent).toContain("Maria"));
    expect(row("applicant.first_name").textContent).toContain("Not confirmed yet");
    expect(panel().getByText("M - A - R - I - A")).toBeTruthy();
    // The call claims to be further; the application has not confirmed anything.
    await says(session({ key: "applicant.middle_name", revision: p.view.revision }));
    expect(row("applicant.first_name").className).toContain("pending");
    const c = await store.execute({ type: "confirm", address, candidateId: p.ok ? p.candidateId! : "" }, p.view.revision);
    await says(session({ key: "applicant.middle_name", revision: c.view.revision }));
    await waitFor(() => expect(row("applicant.first_name").textContent).toContain("Confirmed"));
    expect(fns.applicationChanged).not.toHaveBeenCalled();
  });
  it("an answer being typed survives when the assistant goes on; afterwards the form follows again", async () => {
    const { scenario: s, ids } = syntheticHousehold();
    const revision = s.state.revision;
    const { says } = await open(s.state, session({ key: "applicant.middle_name", revision }));
    fireEvent.click(main().getByRole("button", { name: /^Change: What is the best phone number/ }));
    fireEvent.change(main().getByRole("textbox"), { target: { value: "614 555 0177" } });
    await says(session({ key: `${ids.maria}/person.middle_name`, personId: ids.maria, revision }));
    expect((main().getByRole("textbox") as HTMLInputElement).value).toBe("614 555 0177");
    expect(main().getByRole("button", { name: "Go to the current question" })).toBeTruthy();
    fireEvent.click(main().getByRole("button", { name: "Check my answer" }));
    await settle();
    fireEvent.click(main().getByRole("button", { name: "Yes, confirm" }));
    await settle();
    expect(asking()).toEqual([`${ids.maria}/person.middle_name`]);
    expect((await store.load()).sections[1]!.fields.find((f) => f.key === "applicant.phone")).toMatchObject({ confirmed: "(614) 555-0177" });
  });
  it("stays where the person went, until they come back", async () => {
    const { scenario: s } = syntheticHousehold();
    await open(s.state, session({ key: "applicant.middle_name", revision: s.state.revision }));
    fireEvent.click(main().getByRole("button", { name: /^Step 3/ }));
    expect(asking()).toEqual([]);
    expect(main().getByRole("heading", { level: 3, name: "Current employment" })).toBeTruthy();
    fireEvent.click(main().getByRole("button", { name: "Go to the current question" }));
    expect(asking()).toEqual(["applicant.middle_name"]);
  });
});

describe("answers read back together", () => {
  const pair = () => {
    const { scenario: s, ids } = syntheticHousehold();
    s.propose("employment.gross_pay", { amount: "320", basis: "gross" }, ids.job2).propose("employment.pay_frequency", "weekly", ids.job2);
    const group = [`${ids.job2}/employment.gross_pay`, `${ids.job2}/employment.pay_frequency`];
    return { s, ids, group, now: (revision: number) => session({ kind: "confirm", key: group[0], group, personId: ids.maria, readBack: "delivered", revision }) };
  };
  it("are all shown and marked, and one press confirms exactly these", async () => {
    const { s, group, now } = pair();
    await open(s.state, now(s.state.revision));
    expect(asking()).toEqual(group);
    expect([...document.querySelectorAll(".voice-heard dd:not(.voice-change)")].map((d) => d.textContent)).toEqual(["$320.00 gross", "Weekly"]);
    fireEvent.click(panel().getByRole("button", { name: "Yes, all of this is right" }));
    await waitFor(async () => expect((await store.load()).revision).toBe(s.state.revision + 2));
  });
  it("each can be corrected alone; the rest stays unconfirmed and keeps its own candidate", async () => {
    const { s, ids, now } = pair();
    await open(s.state, now(s.state.revision));
    const fields = async () => (await store.load()).sections.flatMap((x) => x.groups).flatMap((g) => g.records).find((r) => r.recordId === ids.job2)!.fields;
    const often = async () => (await fields()).find((x) => x.address.fieldId === "employment.pay_frequency");
    const pay = () => row(`${ids.job2}/employment.gross_pay`);
    fireEvent.click(panel().getAllByRole("button", { name: /^Change: / })[0]!);
    expect(within(pay()).getByRole("heading", { level: 4 })).toBeTruthy(); // opened on the form, nothing is saved by that
    expect((await store.load()).revision).toBe(s.state.revision);
    fireEvent.click(within(pay()).getByRole("button", { name: "Yes, confirm" }));
    await settle();
    // The call still reports both. Only the one that is open in the application is shown.
    expect(panel().getByText("Weekly")).toBeTruthy();
    expect(panel().queryByText("$320.00 gross")).toBeNull();
    expect(await often()).toMatchObject({ confirmed: null });
    fireEvent.click(panel().getByRole("button", { name: "Yes, that's right" }));
    await settle();
    expect(await often()).toMatchObject({ confirmed: "Weekly", pending: null });
  });
  it("a value that changed meanwhile is not confirmed with the old yes", async () => {
    const { s, ids, now } = pair();
    await open(s.state, now(s.state.revision));
    await store.execute({ type: "propose", address: { fieldId: "employment.gross_pay", recordId: ids.job2 }, raw: { amount: "999", basis: "gross" } }, s.state.revision); // elsewhere
    fireEvent.click(panel().getByRole("button", { name: "Yes, all of this is right" }));
    expect((await screen.findAllByRole("alert")).map((x) => x.textContent).join()).toMatch(/changed/);
    const f = (await store.load()).sections.flatMap((x) => x.groups).flatMap((g) => g.records).find((r) => r.recordId === ids.job2)!.fields;
    expect(f.find((x) => x.address.fieldId === "employment.gross_pay")).toMatchObject({ confirmed: "$300.00 gross", pending: { display: "$999.00 gross" } });
    expect(f.find((x) => x.address.fieldId === "employment.pay_frequency")).toMatchObject({ confirmed: null });
  });
});

describe("one session in every view", () => {
  const tools = () => ({ audio: document.querySelector("audio"), voice: screen.getByLabelText("Voice assistant") });
  it("full screen, form only and back neither restart nor end it", async () => {
    await open(undefined, session({ key: "parties.respondent_role" }));
    const before = tools();
    fireEvent.click(panel().getByRole("button", { name: "Full screen" }));
    expect(screen.queryByRole("main")).toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByRole("main")).toBeTruthy();
    for (const name of ["Household", "Review", "One question at a time", "All sections"]) fireEvent.click(within(screen.getByRole("group", { name: "View" })).getByRole("button", { name }));
    expect(tools()).toEqual(before);
    expect(tools().audio).toBe(before.audio);
    expect(fns.start).not.toHaveBeenCalled();
    expect(fns.stop).not.toHaveBeenCalled();
  });
  it("on a small screen voice and application are shown one at a time, and both keep running", async () => {
    vi.stubGlobal("matchMedia", (media: string) => ({ media, matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }));
    await open(undefined, session({ key: "parties.respondent_role", prompt: "Who are you?" }));
    const { audio } = tools();
    const show = (name: string) => fireEvent.click(within(screen.getByRole("group", { name: "Show" })).getByRole("button", { name }));
    expect(screen.queryByRole("region", { name: "Voice assistant" })).toBeNull();
    expect(screen.getByRole("button", { name: "Pause conversation" })).toBeTruthy(); // the conversation stays in reach
    show("Voice");
    expect(screen.queryByRole("main")).toBeNull();
    fireEvent.click(panel().getByRole("button", { name: "Type answer" }));
    fireEvent.click(panel().getByLabelText("Someone helping"));
    fireEvent.click(panel().getByRole("button", { name: "Confirm: Someone helping" }));
    await waitFor(async () => expect((await store.load()).revision).toBe(2));
    show("Application");
    expect(main().getByText("Someone helping")).toBeTruthy();
    expect(tools().audio).toBe(audio);
    expect(fns.stop).not.toHaveBeenCalled();
  });
  it("the small bar mutes, talks and ends without opening the conversation", async () => {
    vi.stubGlobal("matchMedia", (media: string) => ({ media, matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }));
    const { says } = await open(undefined, session({ key: "parties.respondent_role" }));
    const bar = () => within(screen.getByRole("group", { name: "Conversation" }));
    const show = (name: string) => fireEvent.click(within(screen.getByRole("group", { name: "Show" })).getByRole("button", { name }));
    fireEvent.click(bar().getByRole("button", { name: "Mute microphone" }));
    expect(fns.toggleMute).toHaveBeenCalledTimes(1);
    await says(session({ key: "parties.respondent_role" }, { holdToTalk: true }));
    expect(bar().queryByRole("button", { name: "Mute microphone" })).toBeNull();
    fireEvent.pointerDown(bar().getByRole("button", { name: "Hold to talk" }));
    show("Voice"); // the bar disappears under the finger
    expect(fns.talk.mock.calls).toEqual([[true], [false]]);
    show("Application");
    fireEvent.click(bar().getByRole("button", { name: "End voice conversation" }));
    expect(fns.stop).toHaveBeenCalledTimes(1);
    await says(session(null, { phase: "connecting" }));
    fireEvent.click(bar().getByRole("button", { name: "Cancel voice" }));
    expect(fns.stop).toHaveBeenCalledTimes(2);
  });
  it("while paused, a change on the form is kept from the assistant until the person goes on", async () => {
    const { says } = await open(undefined, session({ key: "parties.respondent_role" }, { paused: true }));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(main().getByRole("button", { name: /^Answer: Are you the contact person/ }));
    fireEvent.click(main().getByRole("button", { name: "Skip for now" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(fns.applicationChanged).not.toHaveBeenCalled();
    await says(session({ key: "parties.respondent_role" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(1_300); });
    expect(fns.applicationChanged).toHaveBeenCalledTimes(1);
  });
  it("controls call the session, and Interrupt works only while the assistant speaks", async () => {
    const { says } = await open(undefined, session({ key: "parties.respondent_role" }));
    const button = (name: string) => panel().getByRole("button", { name }) as HTMLButtonElement;
    expect(button("Interrupt the assistant").disabled).toBe(true);
    await says(session({ key: "parties.respondent_role" }, { playbackAudible: true }));
    for (const name of ["Interrupt the assistant", "Mute microphone", "Pause", "Noisy? Hold a button to talk", "End voice conversation"]) fireEvent.click(button(name));
    expect(button("End voice conversation").textContent).toBe("End"); // "End voice" is what the bounded-context check looks for
    for (const f of [fns.interrupt, fns.toggleMute, fns.pause, fns.toggleHoldToTalk, fns.stop]) expect(f).toHaveBeenCalledTimes(1);
  });
});

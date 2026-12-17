// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApplicationShell } from "@/components/application/ApplicationApp";
import { type ApplicationStore, createInMemoryStore } from "@/core/application/store";
import { ohioMedicaidRegistry as reg } from "@forms/ohio-medicaid/2025-11";
import { SYNTHETIC_AS_OF } from "@forms/ohio-medicaid/2025-11/synthetic-application";

/** The page and the voice session share one saved application. The voice connection is simulated; the form is real. */
const voice = vi.hoisted(() => ({ current: {} as Record<string, unknown>, open: null as null | (() => Promise<Response>) }));
vi.mock("@/components/voice/use-voice-session", () => ({
  openApplicationSession: (grant: string) => Promise.resolve(Response.json({ grant })),
  useVoiceSession: (open: () => Promise<Response>) => { voice.open = open; return voice.current; },
}));
const conversation = (o: object) => ({ revision: 0, kind: "answer", key: "parties.respondent_role", listId: null, prompt: "Who are you?", personId: null, readBack: null, saving: "ok", started: true, ...o });
const session = (o: { phase?: string; conversation?: object | null; status?: string; endReason?: string | null; error?: string | null }) => ({
  bindAudio: () => undefined, phase: o.phase ?? "connected", error: o.error ?? null, muted: false, userSpeaking: false, playbackAudible: false, captions: { captions: [] }, start: vi.fn(), stop: vi.fn(() => Promise.resolve()), toggleMute: vi.fn(), modelAudioStreaming: false, paused: false, pause: vi.fn(), resume: vi.fn(), interrupt: vi.fn(() => Promise.resolve()), applicationChanged: vi.fn(() => Promise.resolve()), repeatQuestion: vi.fn(() => Promise.resolve()), holdToTalk: false, toggleHoldToTalk: vi.fn(), talking: false, talk: vi.fn(), turns: {},
  snapshot: o.conversation === null ? null : { session: { status: o.status ?? "connected", endReason: o.endReason ?? null }, inputTurns: [], conversation: conversation(o.conversation ?? {}) },
});
let store: ApplicationStore;
let loads = 0;
beforeEach(() => {
  const inner = createInMemoryStore(reg, { asOf: SYNTHETIC_AS_OF });
  loads = 0;
  store = { ...inner, durable: true, load: () => { loads++; return inner.load(); } };
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });
const show = async () => { const r = render(<ApplicationShell store={store} voiceFor="app-1" />); await screen.findByRole("region", { name: "Voice assistant" }); return r; };
const address = { fieldId: "parties.respondent_role", recordId: null };

describe("voice panel", () => {
  it("shows what voice saved, from the page's own saved view", async () => {
    voice.current = session({});
    const { rerender } = await show();
    const before = loads;
    await store.execute({ type: "propose", address, raw: "helper" }, 0); // the voice server saved this
    voice.current = session({ conversation: { revision: 1, kind: "confirm", readBack: "delivered" } });
    rerender(<ApplicationShell store={store} voiceFor="app-1" />);
    expect(await screen.findByText("Heard, not confirmed yet")).toBeTruthy();
    expect(screen.getAllByText("Someone helping").length).toBeGreaterThan(0);
    expect(loads).toBe(before + 1);
    expect(voice.current.applicationChanged).not.toHaveBeenCalled();
  });
  it("tells voice once about a change made on screen, after a short pause", async () => {
    voice.current = session({});
    await show();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(screen.getByRole("button", { name: /^Answer: Are you the contact person/ }));
    fireEvent.click(screen.getByLabelText("Someone helping"));
    fireEvent.click(screen.getByRole("button", { name: "Confirm: Someone helping" }));
    await waitFor(() => expect(screen.getByText("Saved version 2")).toBeTruthy());
    expect(voice.current.applicationChanged).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1_300); });
    expect(voice.current.applicationChanged).toHaveBeenCalledTimes(1);
  });
  it("starts with a grant from the page's own API, and keeps it nowhere", async () => {
    voice.current = session({ phase: "idle", conversation: null });
    await show();
    const fetched: string[] = [];
    vi.stubGlobal("fetch", (url: string) => { fetched.push(url); return Promise.resolve(Response.json({ grant: "G".repeat(43), expiresInSeconds: 60 }, { status: 201 })); });
    expect(await (await voice.open!()).json()).toEqual({ grant: "G".repeat(43) });
    expect(fetched).toEqual(["/api/applications/app-1/voice-grant"]);
    expect(document.body.innerHTML).not.toContain("GGGG");
    expect(localStorage.length + sessionStorage.length).toBe(0);
  });
  it("stops when the server ended the session, and says why", async () => {
    voice.current = session({ status: "ended", endReason: "replaced" });
    const { rerender } = await show();
    await waitFor(() => expect(voice.current.stop).toHaveBeenCalled());
    voice.current = session({ phase: "ended", status: "ended", endReason: "replaced" });
    rerender(<ApplicationShell store={store} voiceFor="app-1" />);
    expect(screen.getByText(/started somewhere else/)).toBeTruthy();
  });
  it("a failure is explained and the form stays usable", async () => {
    voice.current = session({ phase: "error", conversation: null, error: "MIC_PERMISSION_DENIED" });
    await show();
    expect(screen.getByText(/microphone is blocked/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Confirm" })).toBeTruthy();
  });
  it("says when the assistant could not ask the question, and repeats it only when asked to", async () => {
    voice.current = session({ conversation: { delivery: "failed" } });
    await show();
    expect(screen.getByRole("alert").textContent).toMatch(/didn't manage to ask the current question/);
    expect(voice.current.repeatQuestion).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Repeat the question" }));
    expect(voice.current.repeatQuestion).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Answer this on screen" })).toBeTruthy();
  });
  it("an answer that voice could not confirm gets a button with the value, and only the button confirms it", async () => {
    voice.current = session({});
    const { rerender } = await show();
    await store.execute({ type: "propose", address, raw: "helper" }, 0);
    voice.current = session({ conversation: { revision: 1, key: "parties.contact_is_person_1", confirmOnScreen: ["parties.respondent_role"] } });
    rerender(<ApplicationShell store={store} voiceFor="app-1" />);
    const panel = screen.getByRole("region", { name: "Voice assistant" });
    const button = await waitFor(() => { const b = [...panel.querySelectorAll("button")].find((x) => x.textContent === "Confirm: Someone helping"); if (!b) throw new Error("no button"); return b; });
    expect((await store.load()).revision).toBe(1);
    fireEvent.click(button);
    await waitFor(async () => expect((await store.load()).revision).toBe(2));
  });
  it("hold to talk: the button reports down and up, also from the keyboard", async () => {
    voice.current = { ...session({}), holdToTalk: true };
    await show();
    const b = screen.getByRole("button", { name: "Hold to talk" });
    fireEvent.pointerDown(b); fireEvent.pointerUp(b);
    fireEvent.keyDown(b, { key: " " }); fireEvent.keyDown(b, { key: " ", repeat: true }); fireEvent.keyUp(b, { key: " " });
    expect((voice.current.talk as ReturnType<typeof vi.fn>).mock.calls).toEqual([[true], [false], [true], [false]]);
    expect(screen.queryByRole("button", { name: "Mute microphone" })).toBeNull();
  });
  it("is not offered for an application that is not saved", async () => {
    render(<ApplicationShell store={store} />);
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByRole("region", { name: "Voice assistant" })).toBeNull();
  });
});

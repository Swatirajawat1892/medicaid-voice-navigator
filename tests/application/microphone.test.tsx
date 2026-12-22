// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TalkButton } from "@/components/voice/TalkButton";
import { microphoneOpen, newMicrophone } from "@/components/voice/microphone";
import { useVoiceSession } from "@/components/voice/use-voice-session";

/**
 * When sound may leave the browser. The real voice hook; microphone, speech gate, connection and voice server are mocked.
 * Closed means both tracks: the gate keeps the last seconds and could still send them after the microphone was closed.
 */
const gate = vi.hoisted(() => ({ track: { enabled: true, stop() {} }, forced: false, on: true }));
vi.mock("@/components/voice/speech-gate", () => ({
  createMicGate: () => Promise.resolve(gate.on ? { track: gate.track, setSpeaking: () => undefined, setForced: (x: boolean) => { gate.forced = x; }, close: () => undefined } : null),
}));
interface Track { enabled: boolean; readyState: string; label: string; stop(): void; getSettings(): object }
let tracks: Track[], posts: string[], metrics: { kind: string; valueMs: number }[], channel: { onmessage?: (e: { data: string }) => void };
class Peer {
  connectionState = "new";
  onconnectionstatechange?: () => void;
  addTrack() {}
  getSenders() { return []; }
  createDataChannel() { channel = { close() {} } as never; return channel; }
  createOffer() { return Promise.resolve({ type: "offer", sdp: "v=0" }); }
  setLocalDescription() { return Promise.resolve(); }
  setRemoteDescription() { this.connectionState = "connected"; this.onconnectionstatechange?.(); return Promise.resolve(); }
  close() { this.connectionState = "closed"; }
}
beforeEach(() => {
  vi.useFakeTimers();
  tracks = []; posts = []; metrics = [];
  Object.assign(gate, { forced: false, on: true });
  gate.track.enabled = true;
  vi.stubGlobal("RTCPeerConnection", Peer);
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: () => {
    const t: Track = { enabled: true, readyState: "live", label: "", stop() { this.readyState = "ended"; }, getSettings: () => ({}) };
    tracks.push(t);
    return Promise.resolve({ getAudioTracks: () => [t], getTracks: () => [t] });
  } } });
  vi.stubGlobal("fetch", (url: string, o?: { body?: string }) => {
    const what = url.split("/").at(-1)!;
    if (what === "client-metrics") metrics.push(JSON.parse(o!.body!) as never);
    else if (what !== "state") posts.push(what);
    if (what === "call") return Promise.resolve(new Response("v=0", { status: 201 }));
    if (what === "state") return Promise.resolve(Response.json({ session: { status: "connected", endReason: null }, inputTurns: [] }));
    return Promise.resolve(Response.json({ sessionId: "s", sessionToken: "t", mic: { speechGate: true } }));
  });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const call = async () => {
  const { result, unmount } = renderHook(() => useVoiceSession());
  await act(async () => { await result.current.start(); });
  expect(result.current.phase).toBe("connected");
  const v = result.current;
  /** The functions of one render, as two quick presses get them, or fresh ones. */
  return { now: () => result.current, first: v, unmount, do: (f: (v: ReturnType<typeof useVoiceSession>) => void) => act(async () => { f(result.current); }) };
};
const open = () => ({ mic: tracks.at(-1)!.enabled, out: gate.track.enabled });
const OPEN = { mic: true, out: true }, CLOSED = { mic: false, out: false };
const count = (kind: string) => metrics.filter((m) => m.kind === kind).length;

describe("the rule", () => {
  it("pause wins over everything, holding over muting", () => {
    for (const muted of [true, false]) for (const hold of [true, false]) for (const pressed of [true, false]) for (const ending of [true, false]) {
      const m = { ...newMicrophone(), muted, hold, pressed, ending };
      expect(microphoneOpen({ ...m, paused: true })).toBe(false);
      expect(microphoneOpen(m)).toBe(hold ? pressed || ending : !muted);
    }
  });
});

describe("pause, resume and mute", () => {
  it("closes the microphone and what the speech gate still keeps, and opens both again", async () => {
    const c = await call();
    expect(open()).toEqual(OPEN);
    await c.do((v) => v.pause());
    expect(open()).toEqual(CLOSED);
    await c.do((v) => v.resume());
    expect(open()).toEqual(OPEN);
    await c.do((v) => v.toggleMute());
    expect(open()).toEqual(CLOSED);
  });
  it("pressed faster than the page renders, each press counts once", async () => {
    const c = await call(), v = c.first;
    await act(async () => { v.pause(); v.pause(); });
    expect(posts.filter((x) => x === "interrupt")).toHaveLength(1);
    expect(open()).toEqual(CLOSED);
    await act(async () => { v.resume(); v.resume(); v.pause(); });
    expect(posts.filter((x) => x === "repeat-question")).toHaveLength(1);
    expect(open()).toEqual(CLOSED);
    expect(c.now().paused).toBe(true);
    await act(async () => { v.resume(); v.toggleMute(); v.toggleMute(); });
    expect(open()).toEqual(OPEN);
  });
  it("muted stays muted over a pause", async () => {
    const c = await call();
    await c.do((v) => v.toggleMute());
    await c.do((v) => v.pause());
    await c.do((v) => v.resume());
    expect(open()).toEqual(CLOSED);
    expect(c.now()).toMatchObject({ muted: true, paused: false });
  });
  it("a reply that begins during the pause is stopped, one after it is not", async () => {
    const c = await call();
    const reply = () => act(async () => { channel.onmessage!({ data: '{"type":"output_audio_buffer.started","response_id":"r"}' }); });
    await act(async () => { c.first.pause(); c.first.resume(); c.first.pause(); }); // the question of the resume is on its way
    const before = posts.filter((x) => x === "interrupt").length;
    await reply();
    expect(posts.filter((x) => x === "interrupt")).toHaveLength(before + 1);
    await c.do((v) => v.resume());
    await reply();
    expect(posts.filter((x) => x === "interrupt")).toHaveLength(before + 1);
  });
});

describe("hold to talk", () => {
  const holding = async () => { const c = await call(); await c.do((v) => v.toggleHoldToTalk()); return c; };
  it("is open while held and for a moment after", async () => {
    const c = await holding();
    expect(open()).toEqual(CLOSED);
    await c.do((v) => v.talk(true));
    expect([open(), gate.forced, c.now().talking]).toEqual([OPEN, true, true]);
    await c.do((v) => v.talk(false));
    expect([open(), c.now().talking]).toEqual([OPEN, false]);
    await wait(310);
    expect([open(), gate.forced]).toEqual([CLOSED, false]);
    expect([count("talk_pressed"), count("talk_released")]).toEqual([1, 1]);
  });
  it("pressing again during that moment keeps it open", async () => {
    const c = await holding();
    await c.do((v) => { v.talk(true); v.talk(false); });
    await wait(200);
    await c.do((v) => v.talk(true));
    await wait(1_000);
    expect([open(), gate.forced]).toEqual([OPEN, true]);
  });
  it("pausing while held ends the press; letting go later opens nothing, and going on needs a new press", async () => {
    const c = await holding();
    await c.do((v) => v.talk(true));
    await c.do((v) => v.pause());
    expect([open(), gate.forced, c.now().talking, count("talk_released")]).toEqual([CLOSED, false, false, 1]);
    await c.do((v) => v.talk(true)); // ignored
    await c.do((v) => v.talk(false));
    await wait(1_000);
    expect(open()).toEqual(CLOSED);
    await c.do((v) => v.resume());
    expect([open(), gate.forced]).toEqual([CLOSED, false]);
    await c.do((v) => v.talk(true));
    expect(open()).toEqual(OPEN);
    expect([count("talk_pressed"), count("talk_released")]).toEqual([2, 1]);
  });
  it("pausing in the moment after letting go closes at once, and its timer does not act later", async () => {
    const c = await holding();
    await c.do((v) => { v.talk(true); v.talk(false); v.pause(); });
    expect(open()).toEqual(CLOSED);
    await c.do((v) => v.toggleHoldToTalk()); // back to the open microphone, still paused
    expect(open()).toEqual(CLOSED);
    await c.do((v) => v.resume());
    await wait(1_000);
    expect(open()).toEqual(OPEN);
  });
  it("turned off while held: normal microphone, gate not forced, and no late closing", async () => {
    const c = await holding();
    await c.do((v) => v.talk(true));
    await c.do((v) => v.toggleHoldToTalk());
    await c.do((v) => v.talk(false));
    await wait(1_000);
    expect([open(), gate.forced, c.now().talking]).toEqual([OPEN, false, false]);
  });
  it("letting go without a press closes nothing", async () => {
    const c = await call();
    await c.do((v) => v.talk(false));
    await wait(1_000);
    expect([open(), count("talk_released")]).toEqual([OPEN, 0]);
  });
  it("a call that ended while held leaves nothing behind for the next one", async () => {
    const c = await holding();
    await c.do((v) => v.talk(true));
    await c.do((v) => v.talk(false));
    await act(async () => { await c.now().stop(); });
    expect(tracks[0]!.readyState).toBe("ended");
    await c.do((v) => v.toggleHoldToTalk());
    await act(async () => { await c.now().start(); });
    await wait(1_000); // the old timer would have closed the new microphone
    expect([tracks.length, open(), c.now().talking, gate.forced]).toEqual([2, OPEN, false, false]);
  });
  it("a new call in this mode starts closed, also without the gate", async () => {
    const c = await holding();
    await c.do((v) => v.talk(true));
    await act(async () => { await c.now().stop(); });
    gate.on = false;
    await act(async () => { await c.now().start(); });
    expect(tracks.at(-1)!.enabled).toBe(false);
  });
});

describe("any order of presses", () => {
  it("never opens the microphone while paused, and always ends where the buttons say", async () => {
    let x = 7;
    const next = (n: number) => { x = (x * 48271) % 2147483647; return x % n; };
    const c = await call();
    const acts = ["pause", "resume", "toggleMute", "toggleHoldToTalk"] as const;
    for (let i = 0; i < 600; i++) {
      const k = next(7);
      await act(async () => {
        if (k < 4) c.now()[acts[k]!](); else if (k === 4) c.now().talk(true); else if (k === 5) c.now().talk(false);
        if (k === 6) await vi.advanceTimersByTimeAsync(next(400));
      });
      const { paused, muted, holdToTalk, talking } = c.now();
      if (paused || (!holdToTalk && muted)) expect(open(), `step ${i}`).toEqual(CLOSED);
      if (!paused && (holdToTalk ? talking : !muted)) expect(open(), `step ${i}`).toEqual(OPEN);
      if (paused || !holdToTalk) expect([gate.forced, talking], `step ${i}`).toEqual([false, false]);
    }
    await wait(1_000);
    const { paused, muted, holdToTalk, talking } = c.now();
    expect(open().mic).toBe(microphoneOpen({ paused, muted, hold: holdToTalk, pressed: talking, ending: false }));
  }, 20_000);
});

describe("the talk button", () => {
  const show = (o: { paused?: boolean; visible?: boolean } = {}) => {
    const talk = vi.fn();
    const ui = (p: typeof o) => <TalkButton session={{ talk, talking: false, paused: p.paused ?? false }} visible={p.visible ?? true} className="talk">Hold to talk</TalkButton>;
    const r = render(ui(o));
    return { calls: () => talk.mock.calls.map((a) => a[0] as boolean), set: (p: typeof o) => r.rerender(ui(p)), unmount: r.unmount, button: screen.getByRole("button") };
  };
  it.each<[string, (b: ReturnType<typeof show>) => void]>([
    ["the finger lets go somewhere else", () => fireEvent.pointerUp(window)],
    ["the system takes the touch", () => fireEvent.pointerCancel(window)],
    ["another view covers it", (b) => b.set({ visible: false })],
    ["the layout removes it", (b) => b.unmount()],
    ["the window loses focus", () => fireEvent.blur(window)],
    ["the person pauses", (b) => b.set({ paused: true })],
  ])("ends the press once when %s", (_, happens) => {
    const b = show();
    fireEvent.pointerDown(b.button);
    happens(b);
    fireEvent.pointerUp(window);
    expect(b.calls()).toEqual([true, false]);
  });
  it("another finger does not end it, and a second one does not start again", () => {
    const b = show();
    const at = (type: string, pointerId: number, target: EventTarget) => act(() => { target.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, button: 0 }), { pointerId })); });
    at("pointerdown", 5, b.button);
    at("pointerdown", 6, b.button);
    at("pointerup", 6, window);
    expect(b.calls()).toEqual([true]);
    at("pointerup", 5, window);
    expect(b.calls()).toEqual([true, false]);
  });
  it("does nothing when nobody holds it, while paused, or with another mouse button", () => {
    const b = show({ paused: true });
    fireEvent.pointerDown(b.button);
    fireEvent.pointerUp(window);
    b.set({});
    fireEvent.pointerDown(b.button, { button: 2 });
    b.unmount();
    expect(b.calls()).toEqual([]);
  });
});

import { describe, expect, it } from "vitest";
import {
  captionReducer,
  CHARS_PER_SECOND,
  displayedText,
  userCaptionView,
  DRAIN_FALLBACK_MS,
  initialCaptionState,
  type AssistantCaption,
  type CaptionAction,
  type CaptionState,
} from "@/components/voice/caption-model";

const ev = (event: Record<string, unknown>): CaptionAction => ({ type: "server_event", event });
const run = (actions: CaptionAction[], start: CaptionState = initialCaptionState) => actions.reduce(captionReducer, start);
const assistant = (s: CaptionState, itemId = "a1") => s.captions.find((c): c is AssistantCaption => c.role === "assistant" && c.itemId === itemId)!;
const GREETING = "Hi, I'm an AI assistant for this demo. What is your first name?";
const generate = (itemId: string, responseId: string, text: string): CaptionAction[] => [
  ev({ type: "response.output_audio_transcript.delta", item_id: itemId, response_id: responseId, delta: text.slice(0, 10) }),
  ev({ type: "response.output_audio_transcript.delta", item_id: itemId, response_id: responseId, delta: text.slice(10) }),
  ev({ type: "response.output_audio_transcript.done", item_id: itemId, response_id: responseId, transcript: text }),
];
const ticks = (ms: number): CaptionAction[] => Array.from({ length: ms / 50 }, () => ({ type: "tick", dtMs: 50 }) as CaptionAction);

describe("caption lifecycle", () => {
  it("buffers the full generated transcript without displaying it before audio plays", () => {
    const s = run(generate("a1", "r1", GREETING));
    const c = assistant(s);
    expect(c.received).toBe(GREETING);
    expect(c.phase).toBe("queued");
    expect(displayedText(c)).toBe("");
  });

  it("does not reveal text while playback is silent", () => {
    const s = run([...generate("a1", "r1", GREETING), ...ticks(2000)]);
    expect(displayedText(assistant(s))).toBe("");
  });

  it("reveals progressively at the estimated rate while audio is audible, at word boundaries", () => {
    const s = run([...generate("a1", "r1", GREETING), { type: "audible", audible: true }, ...ticks(1000)]);
    const c = assistant(s);
    expect(c.phase).toBe("playing");
    const shown = displayedText(c);
    expect(shown.length).toBeLessThanOrEqual(CHARS_PER_SECOND);
    expect(GREETING.startsWith(shown)).toBe(true);
    expect(shown.endsWith(" ")).toBe(false);
    expect(shown.length).toBeGreaterThan(0);
  });

  it("marks the caption spoken only after the buffer drains AND local playback is silent", () => {
    let s = run([...generate("a1", "r1", GREETING), { type: "audible", audible: true }, ...ticks(1000)]);
    s = run([ev({ type: "output_audio_buffer.stopped", response_id: "r1" })], s);
    expect(assistant(s).phase).not.toBe("spoken"); // still audible locally
    s = run([{ type: "audible", audible: false }], s);
    expect(assistant(s).phase).toBe("spoken");
    expect(displayedText(assistant(s))).toBe(GREETING);
  });

  it("falls back to finalizing after the drain timeout", () => {
    let s = run([...generate("a1", "r1", GREETING), { type: "audible", audible: true }]);
    s = run([ev({ type: "output_audio_buffer.stopped", response_id: "r1" }), ...ticks(DRAIN_FALLBACK_MS)], s);
    expect(assistant(s).phase).toBe("spoken");
  });

  it("interruption freezes the caption and marks it interrupted", () => {
    let s = run([...generate("a1", "r1", GREETING), { type: "audible", audible: true }, ...ticks(1000)]);
    const before = displayedText(assistant(s));
    s = run([ev({ type: "output_audio_buffer.cleared", response_id: "r1" }), ...ticks(2000)], s);
    expect(assistant(s).phase).toBe("interrupted");
    expect(displayedText(assistant(s))).toBe(before);
    expect(displayedText(assistant(s)).length).toBeLessThan(GREETING.length);
  });

  it("late transcript events cannot resurrect an interrupted caption", () => {
    let s = run([
      ev({ type: "response.output_audio_transcript.delta", item_id: "a1", response_id: "r1", delta: "Is your name " }),
      { type: "audible", audible: true },
      ...ticks(300),
      ev({ type: "output_audio_buffer.cleared", response_id: "r1" }),
    ]);
    s = run([
      ev({ type: "response.output_audio_transcript.delta", item_id: "a1", response_id: "r1", delta: "Maria? Please confirm." }),
      ev({ type: "response.output_audio_transcript.done", item_id: "a1", response_id: "r1", transcript: "Is your name Maria? Please confirm." }),
      ev({ type: "output_audio_buffer.stopped", response_id: "r1" }),
      { type: "audible", audible: false },
    ], s);
    const c = assistant(s);
    expect(c.phase).toBe("interrupted");
    expect(c.received).toBe("Is your name ");
    expect(s.captions.filter((x) => x.role === "assistant")).toHaveLength(1);
  });

  it("a new response after an interruption captions normally; the old one never resumes", () => {
    let s = run([...generate("a1", "r1", GREETING), { type: "audible", audible: true }, ...ticks(500), ev({ type: "output_audio_buffer.cleared", response_id: "r1" })]);
    s = run([...generate("a2", "r2", "Sure, take your time."), ...ticks(100), ev({ type: "output_audio_buffer.stopped", response_id: "r2" }), { type: "audible", audible: false }], s);
    expect(assistant(s, "a1").phase).toBe("interrupted");
    expect(assistant(s, "a2").phase).toBe("spoken");
    expect(displayedText(assistant(s, "a2"))).toBe("Sure, take your time.");
  });

  it("a cancelled response.done or item truncation interrupts that caption only", () => {
    let s = run([...generate("a1", "r1", "First."), ...generate("a2", "r2", "Second message.")]);
    s = run([ev({ type: "response.done", response: { id: "r2", status: "cancelled" } })], s);
    expect(assistant(s, "a2").phase).toBe("interrupted");
    expect(assistant(s, "a1").phase).toBe("queued");
    s = run([ev({ type: "conversation.item.truncated", item_id: "a1" })], s);
    expect(assistant(s, "a1").phase).toBe("interrupted");
  });

  it("consecutive responses in one buffer reveal in order", () => {
    const s = run([...generate("a1", "r1", "Got it."), ...generate("a2", "r2", "I have Maria. Is that right?"), { type: "audible", audible: true }, ...ticks(1000)]);
    expect(assistant(s, "a1").phase).toBe("played_estimate");
    expect(assistant(s, "a2").phase).toBe("playing");
  });

  it("user captions: placeholder at commit, final text, uncertainty flags kept with text", () => {
    let s = run([ev({ type: "input_audio_buffer.committed", item_id: "u1" })]);
    expect(s.captions[0]).toMatchObject({ role: "user", status: "pending" });
    s = run([ev({ type: "conversation.item.input_audio_transcription.completed", item_id: "u1", transcript: "अ अंजली" })], s);
    expect(s.captions[0]).toMatchObject({ role: "user", status: "final", text: "अ अंजली", quality: { uncertain: true } });
    s = run([ev({ type: "conversation.item.input_audio_transcription.failed", item_id: "u2" })], s);
    expect(s.captions[1]).toMatchObject({ role: "user", status: "failed" });
  });
});

describe("user captions and the input gate (TASK-002.2)", () => {
  const cap = (status: "pending" | "partial" | "final" | "failed" = "final") =>
    ({ role: "user", key: "u:i1", itemId: "i1", text: "Yes, that's right.", status, quality: null }) as const;

  it("rejected or unclear audio is hidden from the normal view, labeled as a raw candidate for developers", () => {
    expect(userCaptionView(cap(), "rejected", "very_low_confidence", false).visible).toBe(false);
    expect(userCaptionView(cap(), "clarify", "low_confidence", false).visible).toBe(false);
    const dev = userCaptionView(cap(), "rejected", "very_low_confidence", true);
    expect(dev).toMatchObject({ visible: true, candidate: true });
    expect(dev.label).toContain("raw candidate");
  });

  it("accepted turns are shown as the user's words; undecided turns are marked as checking", () => {
    expect(userCaptionView(cap(), "accepted", "accepted", false)).toEqual({ visible: true, label: "You", candidate: false });
    expect(userCaptionView(cap(), "pending", null, false)).toMatchObject({ visible: true, candidate: true, label: "You? · checking" });
    expect(userCaptionView(cap("partial"), undefined, undefined, false)).toMatchObject({ candidate: true });
  });
});

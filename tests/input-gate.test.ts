import { describe, expect, it } from "vitest";
import { evaluateCandidateTurn } from "@/core/transcript/turn-gate";

/** Logprobs whose minimum token probability is `min` (others high). */
const lp = (min: number) => [{ logprob: Math.log(0.95) }, { logprob: Math.log(min) }, { logprob: Math.log(0.9) }];
const gate = (transcript: string | null, opts: { min?: number; speechMs?: number | null; status?: "completed" | "failed" | "timeout" } = {}) =>
  evaluateCandidateTurn({
    status: opts.status ?? "completed",
    transcript,
    logprobs: opts.min === undefined ? [{ logprob: Math.log(0.97) }] : lp(opts.min),
    speechMs: opts.speechMs === undefined ? 1200 : opts.speechMs,
  });

describe("input gate (evaluateCandidateTurn)", () => {
  it.each(["Yes.", "No.", "Maria.", "Yeah.", "My first name is Maria.", "S, I, O, B, H, A, N.", "Mimi.", "Lili"])(
    "accepts a reliable short or normal utterance: %j",
    (t) => expect(gate(t, { speechMs: 600 }).decision).toBe("accept"),
  );

  it("rejects failed and timed-out transcription", () => {
    expect(gate(null, { status: "failed" })).toMatchObject({ decision: "reject", reason: "transcription_failed" });
    expect(gate(null, { status: "timeout" })).toMatchObject({ decision: "reject", reason: "transcript_timeout" });
  });

  // Noise-only transcripts observed in the TASK-002.2 evaluation (synthetic noise fixtures).
  it.each(["", ".", "...", " ", "[noise]", "(inaudible)", "Ba ba ba, da da da, goo goo ga.", "Bah-bah-bah, dah-dah-dah, goo-goo-gah.", "Goo goo ga, mbah.", "Da-da-da, goo-goo-ga, m-ba.", "Um,", "Hmm.", "Mm-hmm"])(
    "rejects empty or noise-only input: %j",
    (t) => expect(gate(t).decision).toBe("reject"),
  );

  it("rejects short non-Latin fragments from fillers and babble", () => {
    expect(gate("爸爸。", { min: 0.5 })).toMatchObject({ decision: "reject", reason: "unexpected_script_fragment" });
    expect(gate("啊")).toMatchObject({ decision: "reject", reason: "unexpected_script_fragment" });
  });

  it("asks to clarify longer wrong-script output instead of accepting it", () => {
    expect(gate("अ अंजली")).toMatchObject({ decision: "clarify", reason: "unexpected_script" });
  });

  it("rejects echoes of the transcription prompt", () => {
    expect(gate("Faithfully", { min: 0.013 })).toMatchObject({ decision: "reject" });
    expect(gate("Preserve", { min: 0.05, speechMs: 1068 })).toMatchObject({ decision: "reject", reason: "prompt_echo" });
  });

  it("rejects very low confidence silently (noise in the evaluation)", () => {
    expect(gate("Michelle.", { min: 0 })).toMatchObject({ decision: "reject", reason: "very_low_confidence" });
    expect(gate("My name is Stefanie.", { min: 0.009 })).toMatchObject({ decision: "reject", reason: "very_low_confidence" });
  });

  it("low-confidence fabricated affirmation is never accepted (clarify)", () => {
    expect(gate("Yes, that's right.", { min: 0.05, speechMs: 900 })).toMatchObject({ decision: "clarify", reason: "low_confidence" });
  });

  it("low confidence on implausibly short speech is rejected", () => {
    expect(gate("Yes.", { min: 0.1, speechMs: 320 })).toMatchObject({ decision: "reject", reason: "low_confidence_short" });
  });

  it("typical silence hallucinations are rejected only when evidence is weak", () => {
    expect(gate("Thank you.", { min: 0.1 })).toMatchObject({ decision: "reject", reason: "likely_phantom" });
    expect(gate("Thank you.", { speechMs: 380 })).toMatchObject({ decision: "reject", reason: "likely_phantom" });
    expect(gate("Thank you.", { speechMs: 900 }).decision).toBe("accept");
  });

  it("a misheard name with low confidence is clarified, not accepted ('Priya' -> 'Freya')", () => {
    expect(gate("Freya.", { min: 0.197, speechMs: 1228 })).toMatchObject({ decision: "clarify" });
  });
});

describe("input gate: longer sentence with one weak token (live smoke finding)", () => {
  it("accepts a >3-word sentence whose minimum token probability is >= 0.06 (flagged)", () => {
    const r = gate("Hi there. My first name is Maria.", { min: 0.163, speechMs: 3340 });
    expect(r).toMatchObject({ decision: "accept", reason: "accepted_low_confidence" });
    expect(r.quality?.uncertain).toBe(true);
  });

  it("still clarifies short or very weak utterances", () => {
    expect(gate("Maria.", { min: 0.163 }).decision).toBe("clarify");
    expect(gate("This is not rock.", { min: 0.05 }).decision).toBe("clarify");
  });
});

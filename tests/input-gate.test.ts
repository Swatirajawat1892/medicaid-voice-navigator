import { describe, expect, it } from "vitest";
import { evaluateProposalEvidence, textSupportsValue } from "@/core/harness/proposal-evidence";
import { assessTranscript } from "@/core/transcript/quality";
import { evaluateCandidate, type GateCandidate } from "@/core/voice/input-gate";

const lp = (...probs: number[]) => probs.map((p) => ({ logprob: Math.log(p) }));
const cand = (transcript: string | null, probs?: number[], status: GateCandidate["status"] = "completed"): GateCandidate => ({
  status,
  transcript,
  quality: transcript === null ? null : assessTranscript(transcript, probs ? lp(...probs) : null),
});

describe("input gate (hands-free)", () => {
  it.each([
    ["silence / empty transcript", cand(""), "empty"],
    ["punctuation only", cand("..."), "empty"],
    ["filler only", cand("Um."), "filler_only"],
    ["filler only, several", cand("Uh, hmm."), "filler_only"],
    ["wrong script (babble transcribed as Han)", cand("啊"), "unexpected_script"],
    ["transcription failed", cand(null, undefined, "failed"), "transcript_unavailable"],
    ["transcript never arrived", cand(null, undefined, "missing"), "transcript_unavailable"],
    ["low mean confidence", cand("Yen Cody people reba?", [0.3, 0.4, 0.2, 0.5, 0.6]), "low_confidence"],
    ["short and one very weak token", cand("Lumi.", [0.95, 0.98, 0.15]), "low_confidence_short"],
    ["confidently transcribed toddler babble", cand("Mama, Mama, Mama, Mama, Baba, Mama.", [0.9, 0.95, 0.9, 0.9, 0.9, 0.9]), "babble"],
    ["a single 'Mumma'", cand("Mumma.", [0.9, 0.9]), "babble"],
    ["run-together syllables", cand("Mama. Mama. Mamamum. Mama. Baba. Mama.", [0.9, 0.9]), "babble"],
  ])("rejects %s", (_label, c, reason) => {
    expect(evaluateCandidate(c, "hands_free")).toEqual({ verdict: "reject", reason });
  });

  it.each([
    ["Yes.", [0.98, 0.99]],
    ["No.", [0.97, 0.99]],
    ["Let's start.", [0.9, 0.95, 0.97]],
    ["My first name is Maria.", [0.95, 0.9, 0.97, 0.99, 0.8, 0.95]],
    ["Mm-hmm.", [0.8, 0.9]],
  ])("accepts intentional speech %s", (text, probs) => {
    expect(evaluateCandidate(cand(text, probs), "hands_free").verdict).toBe("accept");
  });

  it("a sentence that merely contains a babble word is not babble", () => {
    expect(evaluateCandidate(cand("My mama is helping me.", [0.9, 0.9, 0.9, 0.9, 0.9]), "hands_free").verdict).toBe("accept");
  });

  it("accepts clear speech without logprobs (no confidence signal)", () => {
    expect(evaluateCandidate(cand("Yes, that's correct."), "hands_free").verdict).toBe("accept");
  });

  it("does not treat confidence as speaker identity: a clear background sentence is accepted", () => {
    // Documented limitation: grounding and confirmation evidence protect state.
    expect(evaluateCandidate(cand("My name is Johnson.", [0.9, 0.9, 0.9, 0.9]), "hands_free").verdict).toBe("accept");
  });
});

describe("input gate distance heuristic (browser-measured level)", () => {
  const clear = (levelDb: number | null, referenceDb: number | null) => ({ ...cand("Yeah, that's right.", [0.99, 0.99]), levelDb, referenceDb });
  it("rejects clear speech much quieter than the user's own accepted turns", () => {
    expect(evaluateCandidate(clear(-42, -24), "hands_free")).toEqual({ verdict: "reject", reason: "distant_voice" });
  });
  it("accepts speech within the allowed drop, and anything without a reference or level", () => {
    expect(evaluateCandidate(clear(-33, -24), "hands_free").verdict).toBe("accept");
    expect(evaluateCandidate(clear(-60, null), "hands_free").verdict).toBe("accept");
    expect(evaluateCandidate(clear(null, -24), "hands_free").verdict).toBe("accept");
  });
  it("can be disabled, and never applies to push-to-talk", () => {
    expect(evaluateCandidate(clear(-42, -24), "hands_free", { minMeanTokenProb: 0.5, minTokenProbShort: 0.2, shortWords: 3, maxLevelDropDb: 0 }).verdict).toBe("accept");
    expect(evaluateCandidate(clear(-42, -24), "push_to_talk").verdict).toBe("accept");
  });
});

describe("input gate (push-to-talk)", () => {
  it("accepts deliberate low-confidence speech but still rejects empty, filler and wrong script", () => {
    expect(evaluateCandidate(cand("Siobhan.", [0.3, 0.1]), "push_to_talk")).toEqual({ verdict: "accept", reason: "push_to_talk" });
    expect(evaluateCandidate(cand(""), "push_to_talk").verdict).toBe("reject");
    expect(evaluateCandidate(cand("Uh."), "push_to_talk").verdict).toBe("reject");
    expect(evaluateCandidate(cand("啊"), "push_to_talk").verdict).toBe("reject");
    expect(evaluateCandidate(cand("Mama."), "push_to_talk").verdict).toBe("accept"); // deliberate press
  });
});

describe("proposal grounding", () => {
  it.each([
    ["My first name is Maria.", "Maria"],
    ["maria", "Maria"],
    ["It's Siobhan. S, I, O, B, H, A, N.", "Siobhan"],
    ["S I O B H A N", "Siobhan"],
    ["M-A-R-I-A", "Maria"],
    ["My name is José.", "Jose"],
  ])("%s supports %s", (text, value) => {
    expect(textSupportsValue(text, value)).toBe(true);
  });

  it.each([
    ["Let's start.", "Scott"],
    ["Mumma.", "Molly"],
    ["My name is Tamara.", "Mara"],
    ["Okay.", "Okay Maria"],
    ["", "Maria"],
  ])("%s does not support %s", (text, value) => {
    expect(textSupportsValue(text, value)).toBe(false);
  });

  it('"Let\'s start" never supports a proposal of Scott', () => {
    const decision = evaluateProposalEvidence({ kind: "utterances", turns: [{ userTurnSeq: 1, status: "completed", transcript: "Let's start.", quality: null }] }, ["Scott"]);
    expect(decision).toEqual({ verdict: "negative", reason: "value_not_in_user_words" });
  });

  it("missing, failed or absent user words are uncertain (never supporting)", () => {
    expect(evaluateProposalEvidence(undefined, ["Maria"]).verdict).toBe("uncertain");
    expect(evaluateProposalEvidence({ kind: "utterances", turns: [] }, ["Maria"]).verdict).toBe("uncertain");
    expect(evaluateProposalEvidence({ kind: "utterances", turns: [{ userTurnSeq: 1, status: "failed", transcript: null, quality: null }] }, ["Maria"]).verdict).toBe("uncertain");
    expect(evaluateProposalEvidence({ kind: "text_message", text: null }, ["Maria"]).verdict).toBe("uncertain");
    expect(evaluateProposalEvidence({ kind: "ui_click" }, ["Maria"]).verdict).toBe("uncertain");
  });

  it("typed Studio text grounds a proposal the same way", () => {
    expect(evaluateProposalEvidence({ kind: "text_message", text: "My name is Ana." }, ["Ana"]).verdict).toBe("affirmative");
    expect(evaluateProposalEvidence({ kind: "text_message", text: "Let's start." }, ["Scott"]).verdict).toBe("negative");
  });
});

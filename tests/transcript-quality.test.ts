import { describe, expect, it } from "vitest";
import { classifyAcknowledgement, evaluateEvidence } from "@/core/harness/confirmation-evidence";
import { assessTranscript, unexpectedScripts } from "@/core/transcript/quality";
import { utterance } from "./helpers";

describe("unexpected-script detection", () => {
  it.each([
    ["啊", ["Han"]],
    ["अ अंजली", ["Devanagari"]],
    ["ਗੁਰਪ੍ਰੀਤ", ["Gurmukhi"]],
    ["Yes, that's José.", []],
    ["My name is Zoë Ångström.", []],
    ["Maria 啊", ["Han"]],
  ])("%j -> %j", (text, scripts) => {
    expect(unexpectedScripts(text)).toEqual(scripts);
  });

  it("flags but does not alter the text", () => {
    const q = assessTranscript("अ अंजली");
    expect(q).toMatchObject({ uncertain: true, reasons: ["unexpected_script:Devanagari"] });
  });

  it("flags low confidence from the minimum token probability", () => {
    expect(assessTranscript("Á!", [{ logprob: Math.log(0.9) }, { logprob: Math.log(0.1) }]).lowConfidence).toBe(true);
    expect(assessTranscript("Yes.", [{ logprob: Math.log(0.98) }]).uncertain).toBe(false);
    expect(assessTranscript("", null).reasons).toEqual(["empty"]);
  });
});

describe("classifyAcknowledgement (conservative)", () => {
  it.each([
    "Yes.", "Yeah, that's right.", "Um, yes.", "Correct.", "That's it.", "Yes, that's correct, Maria.", "Yep", "Right.", "Exactly!",
  ])("affirmative: %j", (text) => expect(classifyAcknowledgement(text, "Maria").verdict).toBe("affirmative"));

  it.each(["No.", "No, that's wrong.", "Not quite.", "Yes... no, wait.", "Nope", "That isn't right", "Yes and no"])(
    "negative: %j",
    (text) => expect(classifyAcknowledgement(text).verdict).toBe("negative"),
  );

  it.each([
    "", "Okay.", "Mm-hmm.", "Sure.", "Maria?", "Wait.", "Hmm.", "What did you say", "Actually, yes.", "I think so.",
    "Yes, and also my husband's name is something I will tell you about later today",
  ])("uncertain: %j", (text) => expect(classifyAcknowledgement(text).verdict).toBe("uncertain"));
});

describe("evaluateEvidence", () => {
  it("combines turns split by VAD", () => {
    expect(evaluateEvidence({ kind: "utterances", turns: [utterance(2, "Yes,"), utterance(3, "that's right.")] }, 1).verdict).toBe("affirmative");
    expect(evaluateEvidence({ kind: "utterances", turns: [utterance(2, "Yes,"), utterance(3, "wait, no.")] }, 1).verdict).toBe("negative");
  });

  it("an uncertain transcript is uncertain even if it looks affirmative", () => {
    const q = assessTranscript("Yes 啊");
    expect(evaluateEvidence({ kind: "utterances", turns: [{ userTurnSeq: 2, status: "completed", transcript: "Yes 啊", quality: q }] }, 1)).toEqual({
      verdict: "uncertain",
      reason: "transcript_uncertain",
    });
  });

  it("a clear negation wins over transcript doubts", () => {
    const q = assessTranscript("No 啊");
    expect(evaluateEvidence({ kind: "utterances", turns: [{ userTurnSeq: 2, status: "completed", transcript: "No 啊", quality: q }] }, 1).verdict).toBe("negative");
  });

  it("failed transcription is uncertain", () => {
    expect(evaluateEvidence({ kind: "utterances", turns: [utterance(2, null, "failed")] }, 1).reason).toBe("transcript_unavailable");
  });

  it("text messages use the same classifier", () => {
    expect(evaluateEvidence({ kind: "text_message", text: "yes that's correct" }, null).verdict).toBe("affirmative");
    expect(evaluateEvidence({ kind: "text_message", text: "no" }, null).verdict).toBe("negative");
    expect(evaluateEvidence({ kind: "text_message", text: null }, null).verdict).toBe("uncertain");
  });
});

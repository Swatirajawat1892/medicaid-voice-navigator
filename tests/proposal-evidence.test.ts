import { describe, expect, it } from "vitest";
import { classifyAcknowledgement, evaluateProposalSupport } from "@/core/harness/confirmation-evidence";
import { valueTokenMinProb } from "@/core/transcript/quality";
import { FIRST_NAME, proposeArgs, setup, utterance } from "./helpers";

const turns = (...texts: (string | null)[]) => ({ kind: "utterances" as const, turns: texts.map((t, i) => utterance(i + 1, t, t === null ? "missing" : "completed")) });

const said = (text: string) => ({ kind: "text_message" as const, text });
const support = (text: string, value: string) => evaluateProposalSupport(said(text), value);

describe("proposal support: current answer only", () => {
  it.each([
    ["My first name is Maria.", "Maria"],
    ["Maria.", "Maria"],
    ["It's Siobhan. S, I, O, B, H, A, N.", "Siobhan"],
    ["S-I-O-B-H-A-N", "Siobhan"],
    ["I'm Gurpreet.", "Gurpreet"],
    ["Call me Ana.", "Ana"],
    ["Uh, Anjali.", "Anjali"],
    ["The applicant is my son, his name is Ravi.", "Ravi"],
    ["Mary Ann", "Mary Ann"],
    ["José", "Jose"],
  ])("supported: %j -> %s", (text, value) => expect(support(text, value)).toMatchObject({ verdict: "supported" }));

  it.each([
    ["Great. Now let's start.", "Scott"],
    ["I'm ready.", "Brittany"],
    ["I'm ready.", "Ready"],
    ["Great. Now let's start.", "Great"],
    ["Okay, go ahead.", "Molly"],
    ["My friend's name is Emily.", "Emily"],
    ["Her name is Emily.", "Emily"],
    ["My daughter Lily is here.", "Lily"],
    ["We drove past Columbus and then stopped near the Maria Stein shrine for lunch.", "Maria"],
    ["I'm Maria and this is my friend Emily.", "Emily"],
    ["My name is Maria. Actually, it's Marie.", "Maria"],
  ])("unsupported: %j -> %s", (text, value) => expect(support(text, value).verdict).toBe("unsupported"));

  it("third-party statements are reported as such", () => {
    expect(support("My friend's name is Emily.", "Emily")).toMatchObject({ verdict: "unsupported", reason: "third_party" });
  });
});

describe("proposal support (evaluateProposalSupport)", () => {
  it("an uncertain or missing transcript cannot authorize a voice mutation", () => {
    expect(evaluateProposalSupport(turns(null), "Maria")).toMatchObject({ verdict: "uncertain" });
    expect(evaluateProposalSupport(undefined, "Maria")).toMatchObject({ verdict: "uncertain", reason: "no_evidence" });
    const lowQuality = { kind: "utterances" as const, turns: [{ ...utterance(1, "My name is Maria."), quality: { empty: false, unexpectedScripts: [], minTokenProb: 0.05, lowConfidence: true, uncertain: true, reasons: ["low_confidence"] } }] };
    expect(evaluateProposalSupport(lowQuality, "Maria")).toMatchObject({ verdict: "uncertain" });
  });

  it("combines a name split across two adjacent VAD turns", () => {
    expect(evaluateProposalSupport(turns("Um, my first name is", "Anjali."), "Anjali")).toMatchObject({ verdict: "supported" });
  });

  it("typed input is deliberate evidence for exactly the typed value", () => {
    expect(evaluateProposalSupport({ kind: "typed", value: "Maria" }, "Maria")).toMatchObject({ verdict: "supported", reason: "typed" });
    expect(evaluateProposalSupport({ kind: "typed", value: "Maria" }, "Mario")).toMatchObject({ verdict: "unsupported" });
  });

  it("a click is never evidence for a value", () => {
    expect(evaluateProposalSupport({ kind: "ui_click" }, "Maria")).toMatchObject({ verdict: "unsupported" });
  });

  it("only the current answer counts: an older name is superseded", () => {
    expect(evaluateProposalSupport(turns("My name is Maria.", "ok", "ok", "ok", "Let's go."), "Maria")).toMatchObject({ verdict: "unsupported" });
    expect(evaluateProposalSupport(turns("My name is Maria.", "Actually, my name is Marie."), "Maria")).toMatchObject({ verdict: "unsupported", reason: "not_the_current_answer" });
    expect(evaluateProposalSupport(turns("My name is Maria.", "Actually, my name is Marie."), "Marie")).toMatchObject({ verdict: "supported", value: "Marie" });
  });
});

describe("propose_answers policy through the executor", () => {
  it.each([
    ["Great. Now let's start.", "Scott"],
    ["I'm ready.", "Brittany"],
    ["My friend's name is Emily.", "Emily"],
  ])("%j cannot produce a proposal for %s (no state change)", async (said, value) => {
    const t = await setup();
    const { result, event } = await t.run("propose_answers", proposeArgs(0, value), {}, "call_x", turns(said));
    expect(result).toMatchObject({ ok: false, code: "PROPOSAL_NOT_SUPPORTED" });
    expect(event.evidence).toMatch(/^utterances:negative:/);
    const s = await t.state();
    expect(s.version).toBe(0);
    expect(s.answers[FIRST_NAME]).toMatchObject({ status: "unanswered", proposed: null });
  });

  it("an unverifiable turn yields PROPOSAL_EVIDENCE_UNCERTAIN", async () => {
    const t = await setup();
    const { result } = await t.run("propose_answers", proposeArgs(0, "Maria"), {}, "call_x", turns(null));
    expect(result).toMatchObject({ ok: false, code: "PROPOSAL_EVIDENCE_UNCERTAIN" });
  });

  it("a valid first name is proposed (and still not confirmed)", async () => {
    const t = await setup();
    const { result } = await t.run("propose_answers", proposeArgs(0, "Maria"), {}, "call_x", turns("My first name is Maria."));
    expect(result).toMatchObject({ ok: true, version: 1 });
    expect((await t.state()).answers[FIRST_NAME]).toMatchObject({ status: "proposed", confirmed: null });
  });
});

describe("tightened affirmative classification", () => {
  it.each(["Yes, my brother is coming tomorrow.", "Yes, I need help with my rent.", "Correct me if I'm going too fast.", "Right, so about my address."])(
    "unrelated sentence containing yes/correct is not a confirmation: %j",
    (text) => expect(classifyAcknowledgement(text, "Maria").verdict).not.toBe("affirmative"),
  );

  it.each(["Yes.", "Yes, that's right, thank you.", "Yes, Maria.", "Yes, M-A-R-I-A.", "Yeah, that's my name.", "That's correct."])(
    "a clear yes (optionally restating the value) still confirms: %j",
    (text) => expect(classifyAcknowledgement(text, "Maria").verdict).toBe("affirmative"),
  );

  it("restating a different name is not a yes", () => {
    expect(classifyAcknowledgement("Yes, Marta.", "Maria").verdict).toBe("uncertain");
  });
});

describe("value-token confidence (TASK-002.2)", () => {
  const tokens = (pairs: [string, number][]) => pairs.map(([token, p]) => ({ token, logprob: Math.log(p) }));
  const flagged = { empty: false, unexpectedScripts: [], minTokenProb: 0.163, lowConfidence: true, uncertain: true, reasons: ["low_confidence"] };
  const turn = (transcript: string, logprobs: { token: string; logprob: number }[]) => ({
    kind: "utterances" as const,
    turns: [{ userTurnSeq: 1, status: "completed" as const, transcript, quality: flagged, logprobs }],
  });

  it("measures only the tokens of the value", () => {
    const lp = tokens([["Hi", 0.163], [" there.", 0.9], [" My", 0.99], [" first", 0.99], [" name", 0.99], [" is", 0.99], [" Mar", 0.8], ["ia", 0.95], [".", 0.99]]);
    expect(valueTokenMinProb(lp, "Maria")).toBeCloseTo(0.8, 5);
    expect(valueTokenMinProb(tokens([["M", 0.9], ["-A", 0.3], ["-R-I-A", 0.9]]), "Maria")).toBeCloseTo(0.3, 5);
    expect(valueTokenMinProb(null, "Maria")).toBeNull();
  });

  it("a flagged sentence supports the name when the name tokens are confident", () => {
    const lp = tokens([["Hi", 0.163], [" there.", 0.9], [" My", 0.99], [" first", 0.99], [" name", 0.99], [" is", 0.99], [" Maria", 0.9], [".", 0.99]]);
    expect(evaluateProposalSupport(turn("Hi there. My first name is Maria.", lp), "Maria")).toMatchObject({ verdict: "supported" });
  });

  it("but not when the name itself is the uncertain part ('Priya' heard as 'Freya')", () => {
    const lp = tokens([["My", 0.99], [" first", 0.99], [" name", 0.99], [" is", 0.99], [" Fre", 0.163], ["ya", 0.7], [".", 0.99]]);
    expect(evaluateProposalSupport(turn("My first name is Freya.", lp), "Freya")).toMatchObject({ verdict: "uncertain" });
  });
});

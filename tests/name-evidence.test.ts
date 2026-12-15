import { describe, expect, it } from "vitest";
import { evaluateProposalSupport } from "@/core/harness/confirmation-evidence";
import { letterHint, resolveNameEvidence, spellOut } from "@/core/harness/name-evidence";

const one = (transcript: string, logprobs?: { token: string; logprob: number }[]) => resolveNameEvidence([{ userTurnSeq: 1, transcript, logprobs: logprobs ?? null }]);
const two = (a: string, b: string) => resolveNameEvidence([{ userTurnSeq: 1, transcript: a }, { userTurnSeq: 2, transcript: b }]);
/** Token logprobs that concatenate exactly to the transcript. */
const toks = (pairs: [string, number][]) => pairs.map(([token, p]) => ({ token, logprob: Math.log(p) }));

describe("resolveNameEvidence: TASK-002.3 regression utterances", () => {
  it.each([
    ["Great, now let's start.", "none", null],
    ["My first name is Surbhi.", "resolved", "Surbhi"],
    ["My first name is Surbhi, S-U-R-B-H-I.", "resolved", "Surbhi"],
    ["My name is Surpi, spelled S-U-R-B-H-I.", "resolved", "Surbhi"],
    ["S U R B H I.", "resolved", "Surbhi"],
    ["My name is Sourabh, S-O-U-R-A-B-H.", "resolved", "Sourabh"],
    ["My name is Priya.", "resolved", "Priya"],
    ["My name is Sara, actually S-A-R-A-H.", "resolved", "Sarah"],
    ["My name is Sara, S-A-R-A-H.", "resolved", "Sarah"],
    ["My name is Anjali, A-N-J-A-L-I.", "resolved", "Anjali"],
    ["My name is Maria. Actually, it's Marie.", "resolved", "Marie"],
    ["My friend's name is Emily.", "third_party", null],
    ["I'm Maria and this is my friend Emily.", "resolved", "Maria"],
  ])("%j -> %s %s", (text, status, candidate) => {
    const r = one(text);
    expect(r.status).toBe(status);
    expect(r.candidate).toBe(candidate);
  });

  it("keeps raw evidence apart from the candidate", () => {
    expect(one("My name is Surpi, spelled S-U-R-B-H-I.")).toMatchObject({ candidate: "Surbhi", source: "spelled", spoken: "Surpi", spelled: "SURBHI", conflict: true, reason: "spelling_overrides_spoken" });
    expect(one("My first name is Surbhi, S-U-R-B-H-I.")).toMatchObject({ spoken: "Surbhi", spelled: "SURBHI", conflict: false });
  });
});

describe("spelling formats", () => {
  it.each(["S-U-R-B-H-I", "S U R B H I", "S, U, R, B, H, I.", "s-u-r-b-h-i", "S. U. R. B. H. I."])("%j -> Surbhi", (t) => expect(one(t).candidate).toBe("Surbhi"));

  it("all-caps letter groups inside a run count as letters ('S-U-R BHI')", () => {
    expect(one("S-U-R BHI").candidate).toBe("Surbhi");
  });

  it("keeps spaces, hyphens and apostrophes from the spoken form when the letters match", () => {
    expect(one("My name is Mary-Ann, M-A-R-Y-A-N-N.").candidate).toBe("Mary-Ann");
    expect(one("It's O'Brien, O-B-R-I-E-N.").candidate).toBe("O'Brien");
    expect(one("My first name is Mary Ann, M A R Y A N N.").candidate).toBe("Mary Ann");
  });

  it("'I' and 'a' alone are words, not spellings", () => {
    expect(one("I am Priya.").candidate).toBe("Priya");
  });
});

describe("spelling across adjacent VAD turns and corrections", () => {
  it("spoken name in one turn, letters in the next (observed live: 'Serpi.' | 'S-U-R-B-H-I')", () => {
    expect(two("My first name is Serpi.", "S-U-R-B-H-I")).toMatchObject({ status: "resolved", candidate: "Surbhi", spoken: "Serpi", turnSeqs: [1, 2] });
  });

  it("a correction turn supersedes the previous name", () => {
    expect(two("My name is Maria.", "Actually, it's Marie.")).toMatchObject({ candidate: "Marie", turnSeqs: [2] });
    expect(two("My name is Sara.", "Actually, S-A-R-A-H.")).toMatchObject({ candidate: "Sarah" });
  });

  it("a name cue at the end of one turn continues into the next", () => {
    expect(two("Um, my first name is", "uh, Anjali.")).toMatchObject({ candidate: "Anjali" });
  });

  it("older, non-adjacent turns are ignored", () => {
    const r = resolveNameEvidence([{ userTurnSeq: 1, transcript: "My name is Maria." }, { userTurnSeq: 3, transcript: "Okay." }]);
    expect(r.status).toBe("none");
  });
});

describe("unreliable or incomplete evidence is never guessed", () => {
  it("uncertain letters are reported by position", () => {
    const lp = toks([["S", 0.9], ["-U", 0.9], ["-R", 0.9], ["-B", 0.9], ["-H", 0.12], ["-I", 0.2]]);
    const r = one("S-U-R-B-H-I", lp);
    expect(r).toMatchObject({ status: "ambiguous", reason: "letters_uncertain", uncertainLetters: [5, 6], candidate: null });
    expect(letterHint(r.uncertainLetters, 6)).toBe("the last two letters");
  });

  it("a spelling that stops early is incomplete, not completed by guessing", () => {
    expect(one("My name is Surbhi, S-U-R-B.")).toMatchObject({ status: "ambiguous", reason: "spelling_incomplete", uncertainLetters: [5] });
  });

  it("a confident spelling wins over an unconfident spoken name (the reported failure)", () => {
    const lp = toks([["My", 0.99], [" first", 0.99], [" name", 0.99], [" is", 0.99], [" Sur", 0.15], ["bhi", 0.5], [",", 0.9], [" S", 0.9], ["-U", 0.9], ["-R", 0.9], ["-B", 0.9], ["-H", 0.9], ["-I", 0.9], [".", 0.9]]);
    expect(one("My first name is Surbhi, S-U-R-B-H-I.", lp)).toMatchObject({ status: "resolved", candidate: "Surbhi", source: "spelled" });
  });

  it("an unconfident spoken name without spelling is ambiguous (ask to spell)", () => {
    const lp = toks([["My", 0.99], [" name", 0.99], [" is", 0.99], [" Sur", 0.15], ["pi", 0.5], [".", 0.9]]);
    expect(one("My name is Surpi.", lp)).toMatchObject({ status: "ambiguous", reason: "spoken_name_uncertain" });
  });

  it("spellOut formats read-backs", () => {
    expect(spellOut("Mary-Ann")).toBe("M-A-R-Y-A-N-N");
  });
});

describe("evaluateProposalSupport with the resolver", () => {
  const voice = (...texts: string[]) => ({ kind: "utterances" as const, turns: texts.map((t, i) => ({ userTurnSeq: i + 1, status: "completed" as const, transcript: t, quality: null })) });

  it("the model's misheard spoken form is replaced by the user's explicit spelling", () => {
    expect(evaluateProposalSupport(voice("My name is Surpi, spelled S-U-R-B-H-I."), "Surpi")).toMatchObject({ verdict: "supported", value: "Surbhi", reason: "spelling_overrides_spoken" });
    expect(evaluateProposalSupport(voice("My name is Sara, actually S-A-R-A-H."), "Sara")).toMatchObject({ verdict: "supported", value: "Sarah" });
  });

  it("a value matching neither form is never recorded as such: the user's own spelling is (no fuzzy matching)", () => {
    expect(evaluateProposalSupport(voice("My name is Surpi, spelled S-U-R-B-H-I."), "Surabhi")).toMatchObject({ verdict: "supported", value: "Surbhi" });
    expect(evaluateProposalSupport(voice("My name is Surpi."), "Surabhi")).toMatchObject({ verdict: "uncertain" });
  });

  it("a spelling that follows someone else's name belongs to them", () => {
    expect(resolveNameEvidence([{ userTurnSeq: 1, transcript: "I'm Maria and this is my friend Emily, E-M-I-L-Y." }])).toMatchObject({ candidate: "Maria", spelled: null });
  });

  it("the reported failure now resolves: spoken token uncertain, spelling confident", () => {
    const lp = toks([["My", 0.99], [" first", 0.99], [" name", 0.99], [" is", 0.99], [" Sur", 0.15], ["bhi", 0.5], [",", 0.9], [" S", 0.9], ["-U", 0.9], ["-R", 0.9], ["-B", 0.9], ["-H", 0.9], ["-I", 0.9], [".", 0.9]]);
    const flagged = { empty: false, unexpectedScripts: [], minTokenProb: 0.15, lowConfidence: true, uncertain: true, reasons: ["low_confidence"] };
    const ev = { kind: "utterances" as const, turns: [{ userTurnSeq: 1, status: "completed" as const, transcript: "My first name is Surbhi, S-U-R-B-H-I.", quality: flagged, logprobs: lp }] };
    expect(evaluateProposalSupport(ev, "Surbhi")).toMatchObject({ verdict: "supported", value: "Surbhi" });
  });

  it("uncertain letters produce a specific hint", () => {
    const lp = toks([["S", 0.9], ["-U", 0.9], ["-R", 0.9], ["-B", 0.9], ["-H", 0.12], ["-I", 0.2]]);
    const ev = { kind: "utterances" as const, turns: [{ userTurnSeq: 1, status: "completed" as const, transcript: "S-U-R-B-H-I", quality: null, logprobs: lp }] };
    expect(evaluateProposalSupport(ev, "Surbhi")).toMatchObject({ verdict: "uncertain", reason: "letters_uncertain: the last two letters" });
  });
});

describe("model value vs. the user's current answer (live findings)", () => {
  const voice = (t: string) => ({ kind: "utterances" as const, turns: [{ userTurnSeq: 1, status: "completed" as const, transcript: t, quality: null }] });

  it("a complete spelling is authoritative even when the model chose another spelling", () => {
    expect(evaluateProposalSupport(voice("My name is Sourabh. S-O-U-R-A-B-H."), "Saurabh")).toMatchObject({ verdict: "supported", value: "Sourabh", reason: "spelling_authoritative" });
  });

  it("spoken only, model and transcript heard different names: ask to spell (uncertain), never record either", () => {
    expect(evaluateProposalSupport(voice("My first name is Serpy."), "Surbhi")).toMatchObject({ verdict: "uncertain", reason: expect.stringMatching(/^heard_differently/) });
  });

  it("a different name present in the answer stays unsupported (superseded or someone else's)", () => {
    expect(evaluateProposalSupport(voice("I'm Maria and this is my friend Emily, E-M-I-L-Y."), "Emily").verdict).toBe("unsupported");
    expect(evaluateProposalSupport(voice("My name is Maria. Actually, it's Marie."), "Maria").verdict).toBe("unsupported");
  });
});

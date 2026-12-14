import type { TranscriptQuality } from "../transcript/quality";

/**
 * Input acceptance gate (deterministic, no model call). Decides whether a
 * finalized user audio item may drive the conversation. Rejected items get no
 * response and are deleted from the model's context.
 *
 * What it can and cannot do: it judges the TRANSCRIPT of an audio segment
 * (empty, filler-only, wrong script, low token confidence). It cannot tell who
 * spoke: a clear sentence from a TV or another person in the room is accepted
 * like the applicant's own. Transcript confidence is not speaker identity.
 * Mutations are protected separately by proposal grounding and confirmation
 * evidence.
 */
export type VoiceMode = "hands_free" | "push_to_talk";

export interface GateCandidate {
  status: "completed" | "failed" | "missing";
  transcript: string | null;
  quality: TranscriptQuality | null;
  /**
   * Browser-measured mic level of this segment (dBFS) and the reference level
   * of the user's recent accepted turns. Distance heuristic only.
   */
  levelDb?: number | null;
  referenceDb?: number | null;
}

export interface GateDecision {
  verdict: "accept" | "reject";
  reason: string;
}

export interface GatePolicy {
  /** Reject hands-free segments whose mean token probability is below this. */
  minMeanTokenProb: number;
  /** Reject hands-free segments whose weakest token is below this AND are short. */
  minTokenProbShort: number;
  /** "Short" for the rule above, in words. */
  shortWords: number;
  /** Reject hands-free segments this many dB quieter than the reference (0 = off). */
  maxLevelDropDb: number;
}

/**
 * Thresholds from the TASK-002.2 synthetic evaluation (see docs/PROGRESS.md);
 * small sample, heuristic.
 */
export const DEFAULT_GATE_POLICY: GatePolicy = {
  minMeanTokenProb: 0.5,
  minTokenProbShort: 0.2,
  shortWords: 3,
  maxLevelDropDb: 12,
};

/** Back-channel answers ("mm-hmm", "uh-huh") are replies, not fillers; confirmation still treats them as uncertain. */
const BACKCHANNEL = /^(m+ ?h?m+ h+m+|mhm+|uh huh)$/;
const FILLERS = new Set(["um", "umm", "uh", "uhh", "er", "erm", "ah", "ahh", "hmm", "hm", "mm", "oh", "eh"]);

/**
 * Baby-talk syllables. Observed in the TASK-002.2 evaluation: synthetic
 * toddler babble ("Mumma! Ba ba") is transcribed confidently as
 * "Mama, Mama, Baba, Mama." Token confidence does not catch it, so in
 * hands-free mode a segment made ONLY of these syllables is not treated as an
 * answer. Heuristic for the reported scenario; it cannot recognise babble in
 * general, and push-to-talk input skips it.
 */
const BABBLE = new Set([
  "mama", "mamma", "mumma", "momma", "mum", "mummy", "mommy", "ma", "mam", "baba", "ba", "dada", "da", "papa", "pa",
  "nana", "na", "gaga", "ga", "goo", "gah", "lala", "la", "yaya", "bubba", "bub",
]);
/** Runs of babble syllables written as one word ("mamamum", "bababa"). */
const BABBLE_RUN = /^(?:ma|mu|mum|mam|mom|ba|bu|da|pa|na|ga|la|ya)+$/;
const isBabble = (w: string) => BABBLE.has(w) || (w.length <= 12 && BABBLE_RUN.test(w));

export function words(text: string): string[] {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

export function evaluateCandidate(c: GateCandidate, mode: VoiceMode, policy: GatePolicy = DEFAULT_GATE_POLICY): GateDecision {
  if (c.status !== "completed" || c.transcript === null) return { verdict: "reject", reason: "transcript_unavailable" };
  const w = words(c.transcript);
  if (w.length === 0) return { verdict: "reject", reason: "empty" };
  if (c.quality?.unexpectedScripts.length) return { verdict: "reject", reason: "unexpected_script" };
  if (!BACKCHANNEL.test(w.join(" ")) && w.every((x) => FILLERS.has(x))) return { verdict: "reject", reason: "filler_only" };
  // Push-to-talk input is deliberate: babble and confidence rules do not apply.
  if (mode === "push_to_talk") return { verdict: "accept", reason: "push_to_talk" };
  if (w.every(isBabble)) return { verdict: "reject", reason: "babble" };
  if (
    policy.maxLevelDropDb > 0 &&
    typeof c.levelDb === "number" &&
    typeof c.referenceDb === "number" &&
    c.levelDb < c.referenceDb - policy.maxLevelDropDb
  ) {
    return { verdict: "reject", reason: "distant_voice" };
  }
  const q = c.quality;
  if (q?.meanTokenProb !== null && q?.meanTokenProb !== undefined && q.meanTokenProb < policy.minMeanTokenProb) {
    return { verdict: "reject", reason: "low_confidence" };
  }
  if (q?.minTokenProb !== null && q?.minTokenProb !== undefined && q.minTokenProb < policy.minTokenProbShort && w.length <= policy.shortWords) {
    return { verdict: "reject", reason: "low_confidence_short" };
  }
  return { verdict: "accept", reason: "clear_speech" };
}

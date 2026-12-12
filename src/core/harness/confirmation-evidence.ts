import { assessTranscript, type TranscriptQuality } from "../transcript/quality";

/**
 * Server-derived evidence that the USER confirmed a proposal. Never built from
 * model output (no model-provided boolean is accepted).
 * - utterances: transcripts of the user's finalized voice turns, received on
 *   the server sideband.
 * - ui_click: the user pressed Confirm next to the value on screen.
 * - text_message: the user's own typed message (Studio text channel).
 */
export interface UtteranceTurn {
  userTurnSeq: number;
  status: "completed" | "failed" | "missing";
  transcript: string | null;
  quality: TranscriptQuality | null;
}

export type ConfirmationEvidence =
  | { kind: "utterances"; turns: UtteranceTurn[] }
  | { kind: "ui_click" }
  | { kind: "text_message"; text: string | null };

export type Verdict = "affirmative" | "negative" | "uncertain";
export interface EvidenceDecision {
  verdict: Verdict;
  reason: string;
}

const NEGATIONS = new Set([
  "no", "nope", "nah", "not", "wrong", "incorrect", "isnt", "wasnt", "dont", "didnt", "doesnt", "never", "mistake",
]);
const HEDGES = new Set([
  "wait", "actually", "but", "hold", "hang", "maybe", "perhaps", "probably", "think", "guess", "sorry", "repeat",
  "again", "what", "huh", "change", "different", "almost", "kind", "sort", "unsure", "unless",
]);
const AFFIRM_WORDS = new Set(["yes", "yeah", "yep", "yup", "correct", "exactly", "absolutely", "definitely", "affirmative", "perfect"]);
const AFFIRM_PHRASES = ["thats right", "that is right", "right", "you got it", "thats it", "that is it", "spot on", "sounds right"];
const MAX_WORDS = 12;

function normalize(text: string): string[] {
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

/**
 * Deterministic, conservative classification of a short acknowledgement.
 * Anything that is not clearly affirmative is negative or uncertain.
 * Fillers (um, uh) are tolerated; questions, hedges and negations are not.
 */
export function classifyAcknowledgement(text: string): EvidenceDecision {
  const raw = text.trim();
  const words = normalize(raw);
  if (words.length === 0) return { verdict: "uncertain", reason: "empty" };
  if (words.some((w) => NEGATIONS.has(w))) return { verdict: "negative", reason: "negation" };
  if (raw.includes("?")) return { verdict: "uncertain", reason: "question" };
  if (words.some((w) => HEDGES.has(w))) return { verdict: "uncertain", reason: "hedge" };
  if (words.length > MAX_WORDS) return { verdict: "uncertain", reason: "too_long" };
  const joined = ` ${words.join(" ")} `;
  const affirmed = words.some((w) => AFFIRM_WORDS.has(w)) || AFFIRM_PHRASES.some((p) => joined.includes(` ${p} `));
  return affirmed ? { verdict: "affirmative", reason: "affirmative" } : { verdict: "uncertain", reason: "no_clear_yes" };
}

/**
 * Evaluates evidence for one proposal. For utterances, only user turns after
 * the delivered read-back count, and all of them are combined (server VAD can
 * split one reply such as "No, | that's wrong" into two turns).
 */
export function evaluateEvidence(evidence: ConfirmationEvidence | undefined, afterUserTurnSeq: number | null): EvidenceDecision {
  if (!evidence) return { verdict: "uncertain", reason: "no_evidence" };
  if (evidence.kind === "ui_click") return { verdict: "affirmative", reason: "ui_click" };
  if (evidence.kind === "text_message") {
    if (!evidence.text) return { verdict: "uncertain", reason: "no_user_text" };
    const quality = assessTranscript(evidence.text);
    if (quality.unexpectedScripts.length) return { verdict: "uncertain", reason: "unexpected_script" };
    return classifyAcknowledgement(evidence.text);
  }
  const turns = evidence.turns.filter((t) => afterUserTurnSeq === null || t.userTurnSeq > afterUserTurnSeq);
  if (turns.length === 0) return { verdict: "uncertain", reason: "no_user_reply" };
  if (turns.some((t) => t.status !== "completed" || t.transcript === null)) return { verdict: "uncertain", reason: "transcript_unavailable" };
  const combined = turns.map((t) => t.transcript).join(" ");
  // A clear negation anywhere wins over transcript-quality doubts.
  const decision = classifyAcknowledgement(combined);
  if (decision.verdict === "negative") return decision;
  if (turns.some((t) => t.quality?.uncertain)) return { verdict: "uncertain", reason: "transcript_uncertain" };
  return decision;
}

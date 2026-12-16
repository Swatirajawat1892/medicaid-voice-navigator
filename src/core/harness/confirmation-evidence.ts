import { assessTranscript, type TokenLogprob, type TranscriptQuality } from "../transcript/quality";
import { letterHint, resolveNameEvidence, sameName, type NameResolution, type NameTurn } from "./name-evidence";

/**
 * Server-derived evidence of what the USER said or did. Never built from model
 * output (no model-provided boolean or quote is accepted).
 * - utterances: transcripts of the user's voice turns, received on the server
 *   sideband. In guarded mode only turns ACCEPTED by the input gate are
 *   included; rejected or clarify turns are excluded.
 * - ui_click: the user pressed Confirm next to the value on screen.
 * - typed: the user typed the value into the on-screen field (deliberate input).
 * - text_message: the user's own typed message (Studio text channel).
 */
export interface UtteranceTurn {
  userTurnSeq: number;
  status: "completed" | "failed" | "missing";
  transcript: string | null;
  quality: TranscriptQuality | null;
  /** Token logprobs (in memory only), used to check the confidence of a proposed value's own tokens. */
  logprobs?: ReadonlyArray<TokenLogprob> | null;
}

export type ConfirmationEvidence =
  | { kind: "utterances"; turns: UtteranceTurn[] }
  | { kind: "ui_click" }
  | { kind: "typed"; value: string }
  | { kind: "text_message"; text: string | null };

/** Alias: the same evidence shape backs proposals and confirmations. */
export type UserEvidence = ConfirmationEvidence;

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
const AFFIRM_WORDS = new Set(["yes", "yeah", "yep", "yup", "correct", "exactly", "absolutely", "definitely", "affirmative", "perfect", "right"]);
const AFFIRM_PHRASES = ["thats right", "that is right", "you got it", "thats it", "that is it", "spot on", "sounds right", "thats correct", "that is correct", "sounds good"];
/** "Yes, that's right, let's proceed": wanting to go on takes nothing back. */
const GO_ON = ["lets proceed", "lets continue", "lets go on", "lets move on", "lets keep going", "please continue", "please proceed", "go ahead", "move on", "go on", "next question", "we can continue", "you can continue", "continue", "proceed"];
/** Words that may accompany a yes without changing its meaning. */
const ACK_GLUE = new Set([
  "um", "uh", "er", "erm", "hmm", "ah", "oh", "well", "so", "okay", "ok", "thank", "thanks", "you", "please", "that", "thats", "is",
  "it", "its", "my", "name", "first", "the", "spelling", "spelled", "all", "totally", "very", "much", "sir", "maam", "great",
]);
const MAX_WORDS = 12;

export function normalizeWords(text: string): string[] {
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

const lettersOnly = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}]/gu, "");

/** Removes the tokens of `value` (as words, or spelled letter by letter) from `words`. */
function withoutValue(words: string[], value: string | undefined): string[] {
  if (!value) return words;
  const target = normalizeWords(value);
  const letters = lettersOnly(value);
  const out: string[] = [];
  for (let i = 0; i < words.length; ) {
    if (target.length && target.every((t, k) => words[i + k] === t)) {
      i += target.length;
      continue;
    }
    // A run of single letters that spells the value.
    let j = i;
    while (j < words.length && words[j]!.length === 1) j++;
    if (j > i && words.slice(i, j).join("") === letters) {
      i = j;
      continue;
    }
    out.push(words[i]!);
    i++;
  }
  return out;
}

/**
 * Deterministic, conservative classification of a reply to a read-back.
 * Affirmative only when the reply consists of affirmations, optionally with a
 * restatement of the proposed value and courtesy/filler words. Unrelated
 * content ("Yes, my brother is coming tomorrow") is uncertain, never a yes.
 * Questions, hedges and negations are never affirmative.
 */
export function classifyAcknowledgement(text: string, value?: string, statement?: string): EvidenceDecision {
  const raw = text.trim();
  const words = normalizeWords(raw);
  if (words.length === 0) return { verdict: "uncertain", reason: "empty" };
  if (statement && repeatsStatement(raw, words, statement)) return { verdict: "affirmative", reason: "affirmative_statement" };
  if (words.some((w) => NEGATIONS.has(w))) return { verdict: "negative", reason: "negation" };
  if (raw.includes("?")) return { verdict: "uncertain", reason: "question" };
  if (words.some((w) => HEDGES.has(w))) return { verdict: "uncertain", reason: "hedge" };
  if (words.length > MAX_WORDS) return { verdict: "uncertain", reason: "too_long" };
  let joined = ` ${withoutValue(words, value).join(" ")} `;
  let affirmed = false;
  for (const p of AFFIRM_PHRASES) {
    if (joined.includes(` ${p} `)) {
      affirmed = true;
      joined = joined.replaceAll(` ${p} `, " ");
    }
  }
  for (const p of GO_ON) joined = joined.replaceAll(` ${p} `, " ");
  const rest = joined.trim().split(/\s+/).filter(Boolean);
  if (rest.some((w) => AFFIRM_WORDS.has(w))) affirmed = true;
  if (!affirmed) return { verdict: "uncertain", reason: "no_clear_yes" };
  const extra = rest.filter((w) => !AFFIRM_WORDS.has(w) && !ACK_GLUE.has(w));
  if (extra.length) return { verdict: "uncertain", reason: "extra_content" };
  return { verdict: "affirmative", reason: "affirmative" };
}

const PRONOUNS = new Set(["i", "im", "we", "you", "he", "hes", "she", "shes", "they", "theyre", "it", "its", "my", "our", "your", "his", "her", "hers", "their", "am", "are", "is", "was", "were", "do", "does", "did", "will", "has", "have", "that", "thats", "this"]);
const CONTRACTED = new Set(["dont", "doesnt", "didnt", "isnt", "arent", "wasnt", "werent", "wont", "hasnt", "havent"]);
/**
 * "Yes, she is my daughter" to "... I have daughter. Is that right?": a yes
 * followed only by words of the sentence that was read back. A "not" counts as
 * repeating only if that sentence says "not" too, and never in "not right".
 */
function repeatsStatement(raw: string, words: readonly string[], statement: string): boolean {
  if (raw.includes("?") || !["yes", "yeah", "yep", "yup", "correct"].includes(words[0]!) || words.length < 2 || words.length > MAX_WORDS + 8) return false;
  const text = ` ${words.join(" ")} `;
  if (words.some((w) => HEDGES.has(w) || ["no", "nope", "nah", "wrong", "incorrect", "never", "mistake"].includes(w)) || / not (?:right|correct|true|it|that|quite|really) | not $/.test(text)) return false;
  const known = new Set(normalizeWords(statement));
  const negated = known.has("not");
  let rest = text;
  for (const p of GO_ON) rest = rest.replaceAll(` ${p} `, " ");
  return rest.trim().split(" ").every((w) => (w === "not" || CONTRACTED.has(w) ? negated : AFFIRM_WORDS.has(w) || ACK_GLUE.has(w) || PRONOUNS.has(w) || known.has(w)));
}

/**
 * Evaluates evidence for one proposal. For utterances, only user turns after
 * the delivered read-back count, and all of them are combined (server VAD can
 * split one reply such as "No, | that's wrong" into two turns).
 */
export function evaluateEvidence(evidence: ConfirmationEvidence | undefined, afterUserTurnSeq: number | null, value?: string, statement?: string): EvidenceDecision {
  if (!evidence) return { verdict: "uncertain", reason: "no_evidence" };
  if (evidence.kind === "ui_click") return { verdict: "affirmative", reason: "ui_click" };
  if (evidence.kind === "typed") return { verdict: "uncertain", reason: "typed_value_is_not_confirmation" };
  if (evidence.kind === "text_message") {
    if (!evidence.text) return { verdict: "uncertain", reason: "no_user_text" };
    const quality = assessTranscript(evidence.text);
    if (quality.unexpectedScripts.length) return { verdict: "uncertain", reason: "unexpected_script" };
    return classifyAcknowledgement(evidence.text, value);
  }
  const turns = evidence.turns.filter((t) => afterUserTurnSeq === null || t.userTurnSeq > afterUserTurnSeq);
  if (turns.length === 0) return { verdict: "uncertain", reason: "no_user_reply" };
  if (turns.some((t) => t.status !== "completed" || t.transcript === null)) return { verdict: "uncertain", reason: "transcript_unavailable" };
  const combined = turns.map((t) => t.transcript).join(" ");
  // A clear negation anywhere wins over transcript-quality doubts.
  const decision = classifyAcknowledgement(combined, value, statement);
  if (decision.verdict === "negative") return decision;
  if (turns.some((t) => t.quality?.uncertain)) return { verdict: "uncertain", reason: "transcript_uncertain" };
  return decision;
}

// ---------------------------------------------------------------------------
// Proposal support (TASK-002.2, rewritten in TASK-002.3): the proposed value must
// be the applicant's first name as the user CURRENTLY states it.

export type SupportVerdict = "supported" | "unsupported" | "uncertain";
export interface SupportDecision {
  verdict: SupportVerdict;
  reason: string;
  /** The value to record (the resolved candidate; may differ from the model's
   *  value when the user's explicit spelling overrides a phonetic transcript). */
  value?: string;
  resolution?: NameResolution;
}

/**
 * Resolves the user's current answer deterministically (name-evidence.ts) and
 * checks the model's proposed value against it:
 * - same letters as the resolved candidate -> supported (candidate recorded);
 * - the model used the misheard spoken form while the user spelled it ->
 *   supported with the SPELLED candidate (the user's own explicit letters);
 * - anything else (older name, someone else's name, invented) -> unsupported;
 * - unclear spelling or an unconfident spoken name -> uncertain, with the
 *   letter positions to ask about.
 * Only the latest answer counts: superseded names cannot be proposed.
 */
export function evaluateProposalSupport(evidence: UserEvidence | undefined, value: string, opts: { about?: "speaker" | "other" } = {}): SupportDecision {
  if (!evidence) return { verdict: "uncertain", reason: "no_evidence" };
  if (evidence.kind === "typed") {
    return sameName(evidence.value, value) ? { verdict: "supported", reason: "typed", value: evidence.value } : { verdict: "unsupported", reason: "typed_value_mismatch" };
  }
  if (evidence.kind === "ui_click") return { verdict: "unsupported", reason: "click_is_not_a_value" };
  let turns: NameTurn[];
  if (evidence.kind === "text_message") {
    if (!evidence.text) return { verdict: "uncertain", reason: "no_user_text" };
    turns = [{ userTurnSeq: 1, transcript: evidence.text }];
  } else {
    const last = evidence.turns.at(-1);
    if (!last) return { verdict: "uncertain", reason: "no_user_turn" };
    if (last.status !== "completed" || last.transcript === null) return { verdict: "uncertain", reason: "transcript_unavailable" };
    // Wrong-script or empty transcripts are never evidence; low confidence is
    // judged per name token / per letter by the resolver.
    turns = evidence.turns
      .filter((t) => t.status === "completed" && t.transcript !== null && !t.quality?.unexpectedScripts.length && !t.quality?.empty)
      // Flagged low confidence without token probabilities cannot be checked per letter.
      .filter((t) => !(t.quality?.lowConfidence && !t.logprobs?.length))
      .map((t) => ({ userTurnSeq: t.userTurnSeq, transcript: t.transcript!, logprobs: t.logprobs ?? null }));
    if (turns.at(-1)?.userTurnSeq !== last.userTurnSeq) return { verdict: "uncertain", reason: "transcript_unreliable" };
  }
  const resolution = resolveNameEvidence(turns, opts);
  switch (resolution.status) {
    case "third_party":
      return { verdict: "unsupported", reason: "third_party", resolution };
    case "none":
      return { verdict: "unsupported", reason: "no_name_in_current_answer", resolution };
    case "ambiguous": {
      const total = resolution.spelled?.length ?? null;
      const hint = resolution.reason === "spoken_name_uncertain" ? "the name (ask them to spell it)" : letterHint(resolution.uncertainLetters, total);
      return { verdict: "uncertain", reason: `${resolution.reason}: ${hint}`, resolution };
    }
    case "resolved": {
      const candidate = resolution.candidate!;
      if (sameName(value, candidate)) return { verdict: "supported", reason: resolution.reason, value: candidate, resolution };
      // The model used the misheard spoken form while the user spelled it.
      if (resolution.source === "spelled" && resolution.spoken && sameName(value, resolution.spoken)) {
        return { verdict: "supported", reason: "spelling_overrides_spoken", value: candidate, resolution };
      }
      // A name the model took from elsewhere in the answer (an earlier, superseded
      // name or someone else's) is never the applicant's current answer.
      const words = turns.flatMap((t) => t.transcript.split(/[^\p{L}\p{M}'’-]+/u)).filter(Boolean);
      if (words.some((w) => sameName(w, value))) return { verdict: "unsupported", reason: "not_the_current_answer", resolution };
      // The user spelled it completely and reliably: their letters are the answer,
      // whatever spelling the model chose ("Saurabh" vs spelled S-O-U-R-A-B-H).
      if (resolution.source === "spelled") return { verdict: "supported", reason: "spelling_authoritative", value: candidate, resolution };
      // Spoken only and the model heard something the transcript did not: the
      // two hearings disagree, so ask the user to spell it (no fuzzy matching).
      return { verdict: "uncertain", reason: "heard_differently: the name (ask them to spell it)", resolution };
    }
  }
}

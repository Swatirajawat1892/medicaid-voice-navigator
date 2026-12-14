import { assessTranscript, LOW_CONFIDENCE_MIN_TOKEN_PROB, valueTokenMinProb, type TokenLogprob, type TranscriptQuality } from "../transcript/quality";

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
export function classifyAcknowledgement(text: string, value?: string): EvidenceDecision {
  const raw = text.trim();
  const words = normalizeWords(raw);
  if (words.length === 0) return { verdict: "uncertain", reason: "empty" };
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
  const rest = joined.trim().split(/\s+/).filter(Boolean);
  if (rest.some((w) => AFFIRM_WORDS.has(w))) affirmed = true;
  if (!affirmed) return { verdict: "uncertain", reason: "no_clear_yes" };
  const extra = rest.filter((w) => !AFFIRM_WORDS.has(w) && !ACK_GLUE.has(w));
  if (extra.length) return { verdict: "uncertain", reason: "extra_content" };
  return { verdict: "affirmative", reason: "affirmative" };
}

/**
 * Evaluates evidence for one proposal. For utterances, only user turns after
 * the delivered read-back count, and all of them are combined (server VAD can
 * split one reply such as "No, | that's wrong" into two turns).
 */
export function evaluateEvidence(evidence: ConfirmationEvidence | undefined, afterUserTurnSeq: number | null, value?: string): EvidenceDecision {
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
  const decision = classifyAcknowledgement(combined, value);
  if (decision.verdict === "negative") return decision;
  if (turns.some((t) => t.quality?.uncertain)) return { verdict: "uncertain", reason: "transcript_uncertain" };
  return decision;
}

// ---------------------------------------------------------------------------
// Proposal support (TASK-002.2): a proposed value must come from the user.

export type SupportVerdict = "supported" | "unsupported" | "uncertain";
export interface SupportDecision {
  verdict: SupportVerdict;
  reason: string;
}

/**
 * Conversational words a model might mistake for a name ("I'm ready" ->
 * "Ready", "Great. Let's start" -> "Great") plus babble. Real names that are
 * also words (Hope, Grace, Will) are deliberately not listed.
 */
const NOT_A_NAME = new Set([
  "ready", "fine", "good", "great", "okay", "ok", "sure", "yes", "yeah", "no", "nope", "start", "started", "starting", "begin",
  "here", "there", "sorry", "hello", "hi", "hey", "thanks", "thank", "done", "right", "correct", "well", "going", "now", "just",
  "this", "that", "name", "first", "applicant", "me", "myself", "um", "uh", "mama", "dada", "papa", "baba", "nothing", "none",
  "unknown", "test", "testing", "let", "lets",
]);

/** Words that put the name on someone other than the applicant. */
const THIRD_PARTY = new Set([
  "friend", "friends", "mother", "mothers", "mom", "moms", "mum", "mums", "dad", "dads", "father", "fathers", "son", "sons",
  "daughter", "daughters", "wife", "wifes", "husband", "husbands", "brother", "brothers", "sister", "sisters", "child", "childs",
  "kid", "kids", "partner", "partners", "boyfriend", "boyfriends", "girlfriend", "girlfriends", "neighbor", "neighbors",
  "neighbour", "neighbours", "cousin", "cousins", "aunt", "aunts", "uncle", "uncles", "grandma", "grandmas", "grandpa",
  "grandpas", "grandmother", "grandmothers", "grandfather", "grandfathers", "baby", "babys", "boss", "bosses", "his", "her",
  "their", "he", "she", "hes", "shes", "dog", "dogs", "cat", "cats",
]);
/** Cues that the speaker is naming the applicant (themselves or explicitly the applicant). */
const SELF_CUES = [["my", "name"], ["my", "first", "name"], ["im"], ["i", "am"], ["call", "me"], ["applicant"], ["applicants"]];
/** Cues that the utterance is about a name at all (for longer utterances). */
const NAMING_CUES = [["name"], ["im"], ["i", "am"], ["call", "me"], ["its"], ["it", "is"], ["this", "is"], ["spelled"], ["spell"], ["applicant"], ["applicants"]];
const MAX_UNCUED_WORDS = 6;

const containsSeq = (words: string[], seq: string[]) =>
  words.some((_, i) => seq.every((s, k) => words[i + k] === s));

function valuePresent(words: string[], value: string): boolean {
  const target = normalizeWords(value);
  if (target.length && containsSeq(words, target)) return true;
  // Spelled letter by letter: "M-A-R-I-A", "M A R I A".
  const letters = lettersOnly(value);
  for (let i = 0; i < words.length; i++) {
    let j = i;
    while (j < words.length && words[j]!.length === 1) j++;
    if (j - i >= 2 && words.slice(i, j).join("") === letters) return true;
  }
  return false;
}

/** Does this single piece of user text support `value` as the applicant's first name? */
export function textSupportsName(text: string, value: string): SupportDecision {
  const words = normalizeWords(text);
  const valueWords = normalizeWords(value);
  if (valueWords.length === 0) return { verdict: "unsupported", reason: "empty_value" };
  if (valueWords.every((w) => NOT_A_NAME.has(w))) return { verdict: "unsupported", reason: "not_a_name" };
  if (!valuePresent(words, value)) return { verdict: "unsupported", reason: "value_not_in_user_words" };
  const hasSelfCue = SELF_CUES.some((c) => containsSeq(words, c));
  if (!hasSelfCue && words.some((w) => THIRD_PARTY.has(w))) return { verdict: "unsupported", reason: "third_party" };
  // A spelled run ("S I O B H A N") counts as one word.
  const effectiveLength = words.filter((w, i) => w.length > 1 || words[i - 1]?.length !== 1).length;
  if (effectiveLength > MAX_UNCUED_WORDS && !NAMING_CUES.some((c) => containsSeq(words, c))) {
    return { verdict: "unsupported", reason: "no_naming_context" };
  }
  return { verdict: "supported", reason: "supported" };
}

/**
 * A flagged transcript can still support a value only when it is merely low
 * confidence somewhere else: the tokens of the value itself must be confident
 * ("Hi there" uncertain, "Maria" certain). Wrong-script or empty never.
 */
function usableFor(t: UtteranceTurn, value: string): boolean {
  if (!t.quality?.uncertain) return true;
  if (t.quality.reasons.some((r) => r !== "low_confidence")) return false;
  const p = valueTokenMinProb(t.logprobs, value);
  return p !== null && p >= LOW_CONFIDENCE_MIN_TOKEN_PROB;
}

/**
 * Evaluates whether a proposed first name is supported by what the user said
 * or typed. For voice, each accepted user turn up to the calling turn is
 * checked alone, and adjacent pairs are checked together (VAD can split
 * "My first name is | uh, Anjali"). Missing or failed transcripts are
 * uncertain; an uncertain transcript never independently authorizes a value.
 */
export function evaluateProposalSupport(evidence: UserEvidence | undefined, value: string, maxTurns = 4): SupportDecision {
  if (!evidence) return { verdict: "uncertain", reason: "no_evidence" };
  if (evidence.kind === "typed") {
    return evidence.value === value ? { verdict: "supported", reason: "typed" } : { verdict: "unsupported", reason: "typed_value_mismatch" };
  }
  if (evidence.kind === "ui_click") return { verdict: "unsupported", reason: "click_is_not_a_value" };
  if (evidence.kind === "text_message") {
    if (!evidence.text) return { verdict: "uncertain", reason: "no_user_text" };
    return textSupportsName(evidence.text, value);
  }
  const recent = evidence.turns.slice(-maxTurns);
  if (recent.length === 0) return { verdict: "uncertain", reason: "no_user_turn" };
  const usable = recent.filter((t) => t.status === "completed" && t.transcript !== null && usableFor(t, value));
  const windows: string[] = [];
  for (let i = 0; i < usable.length; i++) {
    windows.push(usable[i]!.transcript!);
    const next = usable[i + 1];
    if (next && next.userTurnSeq === usable[i]!.userTurnSeq + 1) windows.push(`${usable[i]!.transcript} ${next.transcript}`);
  }
  let firstRejection: SupportDecision | null = null;
  for (const w of windows) {
    const d = textSupportsName(w, value);
    if (d.verdict === "supported") return d;
    firstRejection ??= d;
  }
  // The latest turn has no usable transcript yet: the value cannot be verified.
  const last = recent[recent.length - 1]!;
  if (last.status !== "completed" || last.transcript === null || !usableFor(last, value)) {
    return { verdict: "uncertain", reason: "transcript_unavailable" };
  }
  return firstRejection ?? { verdict: "uncertain", reason: "no_usable_transcript" };
}

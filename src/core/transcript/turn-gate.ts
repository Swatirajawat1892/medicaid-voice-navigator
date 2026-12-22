import { assessTranscript, LOW_CONFIDENCE_MIN_TOKEN_PROB, type TokenLogprob, type TranscriptQuality } from "./quality";

/**
 * Input acceptance gate for one committed user audio turn (TASK-002.2).
 * Deterministic and metadata-driven; no model call.
 *
 * - accept: the turn may drive exactly one assistant response.
 * - reject: noise, silence, failure or a likely phantom transcript. No response,
 *   no mutation, and the audio item is removed from the model context.
 * - clarify: possibly intentional but unreliable (low confidence, wrong script).
 *   The item is removed and the assistant asks the user to repeat; it never
 *   becomes an application answer.
 *
 * Short answers ("Yes.", "No.", "Maria.") are accepted when the transcript is
 * reliable: length alone is never a reason to reject.
 */
export type GateDecision = "accept" | "reject" | "clarify";

export interface GateInput {
  status: "completed" | "failed" | "timeout";
  transcript: string | null;
  /** Token logprobs from the transcription event, if any. */
  logprobs?: ReadonlyArray<TokenLogprob> | null;
  /** VAD speech duration (speech_stopped.audio_end_ms - speech_started.audio_start_ms), incl. prefix padding. */
  speechMs: number | null;
}

export interface GateResult {
  decision: GateDecision;
  reason: string;
  quality: TranscriptQuality | null;
}

/** Non-lexical vocalizations and fillers that carry no answer on their own. */
const NOISE_TOKENS = new Set([
  "um", "umm", "uh", "uhh", "uhm", "er", "erm", "ah", "ahh", "oh", "ooh", "hm", "hmm", "hmmm", "mm", "mmm", "mhm", "mmhmm",
  "uhhuh", "huh", "eh", "ha", "haha", "ba", "bah", "da", "dah", "ga", "gah", "goo", "boo", "doo", "buh", "duh", "la", "na",
  "m", "mba", "mbah", "gaga", "googoo", "shh", "psst", "tsk",
]);

/**
 * Words of the neutral transcription prompt. In the TASK-002.2 evaluation the
 * transcriber echoed prompt words ("Faithfully", "Preserve") on clicks.
 */
const PROMPT_WORDS = new Set(
  "transcribe audible english speech faithfully and verbatim preserve spoken names spelling do not infer an expected answer or complete unfinished sentences invent words from unintelligible sounds silence".split(" "),
);

/** Below this minimum token probability almost only noise occurred (1 of 296 speech turns, itself misheard). */
export const VERY_LOW_CONFIDENCE_MIN_TOKEN_PROB = 0.01;

/**
 * Phrases speech recognizers commonly emit for silence or noise. Rejected only
 * when the evidence is weak (low confidence or very short speech); otherwise
 * a real "Thank you." would be lost.
 */
const PHANTOM_PHRASES = new Set([
  "you", "thank you", "thanks", "thank you very much", "thanks for watching", "thank you for watching", "bye", "bye bye",
  "please subscribe", "subtitles by the amara org community", "so", "the end",
]);

const LONG_UTTERANCE_WORDS = 3;
/**
 * EXPERIMENTAL, not a measurement: whether a repeated unclear turn is answered depends on its length only. Up to this many words
 * and milliseconds it is taken for a reply to the question, longer for talk in the room or television. Chosen from synthetic
 * tests, not from people. A short remark in the room is taken for the user, a long answer of the user for the room. The
 * controller takes other values (`unclear` in its options).
 */
export interface AddressedLimits { maxWords: number; maxMs: number }
export const ADDRESSED: AddressedLimits = { maxWords: 8, maxMs: 6000 };
const LONG_UTTERANCE_MIN_TOKEN_PROB = 0.06;

/** VAD speech durations include ~300 ms prefix padding; below this nothing intelligible fits. */
export const MIN_PLAUSIBLE_SPEECH_MS = 450;

export function lexicalTokens(text: string): string[] {
  return text
    .replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g, " ") // [noise], (inaudible), *cough*
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

/** What the conversation expects. `spelling`: a name is being spelled, so "M." alone is a letter and not a hum. */
export interface GateContext { spelling?: boolean }

export function evaluateCandidateTurn(input: GateInput, context: GateContext = {}): GateResult {
  if (input.status === "failed") return { decision: "reject", reason: "transcription_failed", quality: null };
  if (input.status === "timeout") return { decision: "reject", reason: "transcript_timeout", quality: null };
  const text = input.transcript ?? "";
  const quality = assessTranscript(text, input.logprobs);
  const tokens = lexicalTokens(text);
  if (tokens.length === 0) return { decision: "reject", reason: "empty", quality };
  // Letters only, while a name is spelled: not noise, not a phantom and not too short. Their confidence is judged as for any word.
  const letters = context.spelling === true && tokens.every((t) => /^\p{L}$/u.test(t));
  if (letters) {
    if (quality.minTokenProb !== null && quality.minTokenProb < VERY_LOW_CONFIDENCE_MIN_TOKEN_PROB) return { decision: "reject", reason: "very_low_confidence", quality };
    return quality.lowConfidence ? { decision: "clarify", reason: "low_confidence", quality } : { decision: "accept", reason: "spelled_letters", quality };
  }
  // Only fillers and babble syllables ("ba ba", "da-da"). Not a repeated-syllable
  // rule: names such as "Mimi" or "Lili" must still pass.
  if (tokens.every((t) => NOISE_TOKENS.has(t))) return { decision: "reject", reason: "noise_only", quality };
  const short = input.speechMs !== null && input.speechMs < MIN_PLAUSIBLE_SPEECH_MS;
  if (PHANTOM_PHRASES.has(tokens.join(" ")) && (quality.lowConfidence || short)) {
    return { decision: "reject", reason: "likely_phantom", quality };
  }
  if (quality.lowConfidence && tokens.every((t) => PROMPT_WORDS.has(t))) return { decision: "reject", reason: "prompt_echo", quality };
  if (quality.minTokenProb !== null && quality.minTokenProb < VERY_LOW_CONFIDENCE_MIN_TOKEN_PROB) {
    return { decision: "reject", reason: "very_low_confidence", quality };
  }
  if (quality.unexpectedScripts.length) {
    // A few non-Latin letters alone ("啊", "爸爸") came from fillers and babble.
    const latin = [...text].filter((ch) => /\p{Script=Latin}/u.test(ch)).length;
    const other = [...text].filter((ch) => /\p{L}/u.test(ch) && !/\p{Script=Latin}/u.test(ch)).length;
    if (latin === 0 && other <= 3) return { decision: "reject", reason: "unexpected_script_fragment", quality };
    return { decision: "clarify", reason: "unexpected_script", quality };
  }
  if (quality.lowConfidence) {
    // Unreliable AND implausibly short: treat as noise rather than asking.
    if (short) return { decision: "reject", reason: "low_confidence_short", quality };
    // A longer real sentence with one weak token ("Hi there. My first name is
    // Maria." at min 0.16 in a live smoke run) is accepted; in the evaluation
    // every low-confidence noise phantom was <= 3 words or below 0.06. It stays
    // flagged: a name in it needs confident tokens for the name itself.
    const words = tokens.filter((t) => !NOISE_TOKENS.has(t)).length;
    // One weak word in a clear sentence, not a sentence of weak words: that is how television and background talk come out.
    const weak = input.logprobs?.filter((l) => /[\p{L}\p{N}]/u.test(l.token ?? "") && Math.exp(l.logprob) < LOW_CONFIDENCE_MIN_TOKEN_PROB).length ?? 0;
    const mostlyWeak = weak * 2 > (input.logprobs?.filter((l) => /[\p{L}\p{N}]/u.test(l.token ?? "")).length ?? 0);
    if (words > LONG_UTTERANCE_WORDS && !mostlyWeak && (quality.minTokenProb ?? 0) >= LONG_UTTERANCE_MIN_TOKEN_PROB) {
      return { decision: "accept", reason: "accepted_low_confidence", quality };
    }
    return { decision: "clarify", reason: "low_confidence", quality };
  }
  return { decision: "accept", reason: "accepted", quality };
}

/**
 * Whether an unclear turn may be answered although the last one was unclear too: it is as long as a reply to a question, not as
 * long as a conversation in the room. Only for turns the gate asked to clarify; noise was rejected before.
 */
export function soundsAddressed(input: GateInput, limits: AddressedLimits = ADDRESSED, context: GateContext = {}): boolean {
  // While a name is spelled, "M." is a letter, as in evaluateCandidateTurn, and not a hum.
  const words = lexicalTokens(input.transcript ?? "").filter((t) => !NOISE_TOKENS.has(t) || (context.spelling === true && /^\p{L}$/u.test(t))).length;
  return words > 0 && words <= limits.maxWords && (input.speechMs === null || input.speechMs <= limits.maxMs);
}

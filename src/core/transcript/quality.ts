/**
 * Transcript quality signals for user-speech captions and confirmation
 * evidence. The demo conversation is English, so letters outside the Latin
 * script are flagged as UNCERTAIN (never deleted or translated). Observed in
 * TASK-002.1 evaluation: gpt-4o-mini-transcribe without a prompt produced
 * Han ("啊") and Devanagari output for short fragments and accented
 * hesitations.
 *
 * Low confidence uses the minimum token probability from the transcription
 * logprobs. Mean probability did not separate errors in the evaluation
 * (a wrong-script output had mean 0.86); min < 0.2 caught two of the observed
 * errors. Small synthetic sample; treat as a heuristic.
 */
export const LOW_CONFIDENCE_MIN_TOKEN_PROB = 0.2;

const SCRIPTS = [
  "Han", "Devanagari", "Gurmukhi", "Arabic", "Cyrillic", "Bengali", "Tamil", "Telugu", "Gujarati",
  "Hangul", "Hiragana", "Katakana", "Thai", "Hebrew", "Greek",
] as const;
const SCRIPT_RES = SCRIPTS.map((name) => [name, new RegExp(`\\p{Script=${name}}`, "u")] as const);

export interface TranscriptQuality {
  empty: boolean;
  unexpectedScripts: string[];
  minTokenProb: number | null;
  /** Geometric-mean token probability (exp of mean logprob); null without logprobs. */
  meanTokenProb: number | null;
  lowConfidence: boolean;
  uncertain: boolean;
  reasons: string[];
}

export function unexpectedScripts(text: string): string[] {
  const found = new Set<string>();
  for (const ch of text) {
    if (!/\p{L}/u.test(ch) || /\p{Script=Latin}/u.test(ch)) continue;
    found.add(SCRIPT_RES.find(([, re]) => re.test(ch))?.[0] ?? "Other");
  }
  return [...found];
}

export function assessTranscript(text: string, logprobs?: ReadonlyArray<{ logprob: number }> | null): TranscriptQuality {
  const empty = text.trim().length === 0;
  const scripts = unexpectedScripts(text);
  const minTokenProb = logprobs && logprobs.length ? Math.exp(Math.min(...logprobs.map((l) => l.logprob))) : null;
  const meanTokenProb =
    logprobs && logprobs.length ? Math.exp(logprobs.reduce((a, l) => a + l.logprob, 0) / logprobs.length) : null;
  const lowConfidence = minTokenProb !== null && minTokenProb < LOW_CONFIDENCE_MIN_TOKEN_PROB;
  const reasons = [
    ...(empty ? ["empty"] : []),
    ...(scripts.length ? [`unexpected_script:${scripts.join("+")}`] : []),
    ...(lowConfidence ? ["low_confidence"] : []),
  ];
  return { empty, unexpectedScripts: scripts, minTokenProb, meanTokenProb, lowConfidence, uncertain: reasons.length > 0, reasons };
}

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

/** One transcription token with its log probability (Realtime `logprobs` entries). */
export interface TokenLogprob {
  token?: string;
  logprob: number;
}

/**
 * Minimum token probability over the tokens that spell `value` inside the
 * transcript reconstructed from the tokens (case-insensitive; spelled values
 * such as "M-A-R-I-A" match letters only). Null if the tokens are missing or
 * the value is not found.
 */
export function valueTokenMinProb(logprobs: ReadonlyArray<TokenLogprob> | null | undefined, value: string): number | null {
  if (!logprobs?.length || logprobs.some((l) => typeof l.token !== "string")) return null;
  let text = "";
  const spans: Array<[number, number, number]> = [];
  for (const l of logprobs) {
    const start = text.length;
    text += l.token;
    spans.push([start, text.length, l.logprob]);
  }
  const hay = text.toLowerCase();
  const needle = value.toLowerCase();
  let start = hay.indexOf(needle);
  let end = start + needle.length;
  if (start < 0) {
    const map: number[] = [];
    let letters = "";
    for (let i = 0; i < hay.length; i++) {
      if (/\p{L}/u.test(hay[i]!)) {
        letters += hay[i];
        map.push(i);
      }
    }
    const target = needle.replace(/[^\p{L}]/gu, "");
    const j = target ? letters.indexOf(target) : -1;
    if (j < 0) return null;
    start = map[j]!;
    end = map[j + target.length - 1]! + 1;
  }
  const hit = spans.filter(([a, b]) => a < end && b > start).map(([, , lp]) => lp);
  return hit.length ? Math.exp(Math.min(...hit)) : null;
}

export function assessTranscript(text: string, logprobs?: ReadonlyArray<TokenLogprob> | null): TranscriptQuality {
  const empty = text.trim().length === 0;
  const scripts = unexpectedScripts(text);
  const minTokenProb = logprobs && logprobs.length ? Math.exp(Math.min(...logprobs.map((l) => l.logprob))) : null;
  const lowConfidence = minTokenProb !== null && minTokenProb < LOW_CONFIDENCE_MIN_TOKEN_PROB;
  const reasons = [
    ...(empty ? ["empty"] : []),
    ...(scripts.length ? [`unexpected_script:${scripts.join("+")}`] : []),
    ...(lowConfidence ? ["low_confidence"] : []),
  ];
  return { empty, unexpectedScripts: scripts, minTokenProb, lowConfidence, uncertain: reasons.length > 0, reasons };
}

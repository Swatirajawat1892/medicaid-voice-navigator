import { words } from "../voice/input-gate";
import type { ConfirmationEvidence, EvidenceDecision } from "./confirmation-evidence";

/**
 * Grounding for propose_answers (deterministic, no model call). A proposed
 * value must appear in the USER's own recent words: an accepted voice turn's
 * transcript, or the user's typed message in Studio. The model's audio
 * interpretation alone is not evidence: if it heard "Scott" but the
 * transcript says "Let's start", the proposal is refused and the model is told
 * to ask the user to repeat or spell the name.
 *
 * Match rules (letters only, case/diacritics ignored):
 * - the value equals one word of the transcript ("my name is Maria"), or
 * - the value equals a run of single-letter words ("M, A, R, I, A"), or
 * - the value equals a run of hyphen-joined letters ("M-A-R-I-A").
 * Substrings of longer words do not count ("Mara" is not in "Tamara").
 */
export type ProposalVerdict = EvidenceDecision & { verdict: "affirmative" | "uncertain" | "negative" };

const letters = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}]/gu, "");

export function textSupportsValue(text: string, value: string): boolean {
  const needle = letters(value);
  if (!needle) return false;
  const w = words(text.replace(/-/g, " "));
  if (w.some((x) => letters(x) === needle)) return true;
  // Spelled out: consecutive single-letter words.
  for (let i = 0; i < w.length; i++) {
    let run = "";
    for (let j = i; j < w.length && w[j]!.length === 1; j++) {
      run += letters(w[j]!);
      if (run === needle) return true;
    }
  }
  return false;
}

/**
 * Returns affirmative when every value is supported, "negative" (not
 * supported) when transcripts are available but do not contain a value, and
 * uncertain when the user's words are unavailable.
 */
export function evaluateProposalEvidence(evidence: ConfirmationEvidence | undefined, values: string[]): EvidenceDecision {
  if (!evidence) return { verdict: "uncertain", reason: "no_evidence" };
  if (evidence.kind === "ui_click") return { verdict: "uncertain", reason: "ui_click_not_applicable" };
  const texts =
    evidence.kind === "text_message"
      ? evidence.text
        ? [evidence.text]
        : []
      : evidence.turns.filter((t) => t.status === "completed" && t.transcript !== null).map((t) => t.transcript!);
  if (texts.length === 0) return { verdict: "uncertain", reason: "user_words_unavailable" };
  const unsupported = values.filter((v) => !texts.some((t) => textSupportsValue(t, v)));
  if (unsupported.length) return { verdict: "negative", reason: "value_not_in_user_words" };
  return { verdict: "affirmative", reason: "value_in_user_words" };
}

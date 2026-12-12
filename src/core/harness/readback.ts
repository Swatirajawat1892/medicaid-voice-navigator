/**
 * Deterministic read-back check (no model call): does an assistant response's
 * own transcript contain the proposed value? Compares letters only, so both
 * "Maria" and a spelled "M-A-R-I-A" match. Transcripts are inspected in
 * memory and never stored or logged.
 */
function lettersOnly(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}]/gu, "");
}

export function transcriptMentionsValue(transcript: string, value: string): boolean {
  const needle = lettersOnly(value);
  return needle.length > 0 && lettersOnly(transcript).includes(needle);
}

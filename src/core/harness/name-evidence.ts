import type { TokenLogprob } from "../transcript/quality";

/**
 * Deterministic first-name evidence resolver (TASK-002.3). Reads ONLY the
 * user's current answer (the latest accepted turn, plus the adjacent earlier
 * turn when the answer continues across a VAD split) and extracts:
 * - the spoken name in the naming slot ("my (first) name is X", "I'm X",
 *   "it's X", "call me X", or a bare 1-3 word answer), taking the LAST naming
 *   statement so corrections win ("Maria. Actually, it's Marie" -> Marie);
 * - an explicit spelling (runs of single letters: "S-U-R-B-H-I", "S U R B H I",
 *   "S, U, R, B, H, I", all-caps letter groups like "BHI" inside a run).
 *
 * Complete, reliable spelling takes precedence over a conflicting phonetic
 * transcription ("Surpi, spelled S-U-R-B-H-I" -> Surbhi). No fuzzy matching and
 * no guessed letters: an incomplete or low-confidence spelling is reported as
 * ambiguous with the uncertain letter positions, so the assistant can ask for
 * exactly that part. Names said about another person are never the applicant's.
 */
export interface NameTurn {
  userTurnSeq: number;
  transcript: string;
  logprobs?: ReadonlyArray<TokenLogprob> | null;
}

export type NameResolutionStatus = "resolved" | "ambiguous" | "third_party" | "none";

export interface NameResolution {
  status: NameResolutionStatus;
  /** The resolved candidate (only when status is "resolved"). */
  candidate: string | null;
  source: "spelled" | "spoken" | null;
  /** Raw evidence, kept separately from the candidate. */
  spoken: string | null;
  spelled: string | null; // uppercase letters as heard, e.g. "SURBHI"
  conflict: boolean; // spoken and spelled letters differ
  /** What the answer was: a naming statement ("my name is X"), a bare short answer, or letters only. */
  statement: "cue" | "bare" | "spelling_only" | null;
  /** 1-based letter positions whose transcription was uncertain. */
  uncertainLetters: number[];
  reason: string;
  turnSeqs: number[];
}

/** Below this probability a spelled letter or a spoken name token is not trusted. */
export const LETTER_MIN_PROB = 0.3;
export const SPOKEN_NAME_MIN_PROB = 0.2;

interface Tok {
  text: string; // original
  norm: string; // lowercase, accents stripped, apostrophes removed
  start: number;
  end: number;
}

const strip = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "");
const lettersOf = (s: string) => strip(s).toLowerCase().replace(/[^\p{L}]/gu, "");

function tokenize(text: string): Tok[] {
  const out: Tok[] = [];
  for (const m of text.matchAll(/[\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)*/gu)) {
    out.push({ text: m[0], norm: strip(m[0]).toLowerCase().replace(/['’]/g, ""), start: m.index!, end: m.index! + m[0].length });
  }
  return out;
}

const FILLERS = new Set(["um", "uh", "er", "erm", "hmm", "ah", "oh", "well", "so", "okay", "ok", "yes", "yeah", "yep", "no", "nope", "sorry", "hi", "hello", "hey", "there", "please", "thanks", "actually", "and", "the"]);
/** Words that never fill the name slot. */
const NOT_A_NAME = new Set([
  "ready", "fine", "good", "great", "okay", "ok", "sure", "yes", "yeah", "no", "nope", "start", "started", "starting", "begin",
  "here", "there", "sorry", "hello", "hi", "hey", "thanks", "thank", "done", "right", "correct", "well", "going", "now", "just",
  "this", "that", "name", "first", "applicant", "me", "myself", "um", "uh", "mama", "dada", "papa", "baba", "nothing", "none",
  "unknown", "test", "testing", "let", "lets", "spelled", "spelt", "spell", "spelling", "actually", "and", "is", "my", "a", "an",
  "the", "it", "its", "i", "im", "not", "wrong", "go", "ahead", "so", "um", "please", "you", "your", "what", "who", "why",
  "wait", "hold", "hang", "stop", "repeat", "pardon", "excuse", "again", "help", "maybe", "huh", "hmm", "alright", "cool",
  "nice", "perfect", "exactly", "nevermind", "never", "mind", "one", "second", "moment", "minute", "thats", "how", "where",
  "when", "can", "could", "would", "will", "do", "did", "does", "say", "said", "speak", "talk", "listen", "hear", "sounds",
]);
const RELATIONS = new Set([
  "friend", "friends", "mother", "mothers", "mom", "moms", "mum", "mums", "dad", "dads", "father", "fathers", "son", "sons",
  "daughter", "daughters", "wife", "wifes", "husband", "husbands", "brother", "brothers", "sister", "sisters", "child", "childs",
  "kid", "kids", "partner", "partners", "boyfriend", "boyfriends", "girlfriend", "girlfriends", "neighbor", "neighbors",
  "neighbour", "neighbours", "cousin", "cousins", "aunt", "aunts", "uncle", "uncles", "grandma", "grandmas", "grandpa",
  "grandpas", "grandmother", "grandmothers", "grandfather", "grandfathers", "baby", "babys", "boss", "bosses", "dog", "dogs",
  "cat", "cats", "colleague", "colleagues", "roommate", "roommates",
]);
const THIRD_PERSON = new Set(["his", "her", "their", "he", "she", "hes", "shes", "theyre"]);
const POSSESSIVES = new Set(["my", "his", "her", "their", "our"]);
const STOP_AFTER_NAME = new Set(["and", "but", "spelled", "spelt", "actually", "i", "im", "is", "my", "this", "that", "its", "it", "so", "or"]);

/** Naming cues (normalized token sequences); the name slot follows the cue. */
const CUES: string[][] = [
  ["my", "first", "name", "is"], ["first", "name", "is"], ["my", "name", "is"], ["name", "is"], ["names"], ["name"],
  ["i", "am"], ["im"], ["it", "is"], ["its"], ["call", "me"], ["this", "is"],
];

/** A token that is a spelled letter: a single letter, or an all-caps 2-4 letter group inside a run ("BHI"). */
function isLetterTok(t: Tok): boolean {
  return t.norm.length === 1;
}
function isCapsGroup(t: Tok): boolean {
  return /^\p{Lu}{2,4}$/u.test(t.text);
}

interface Run {
  first: number; // token index
  last: number;
  letters: string; // lowercase
}

/** Maximal runs of spelled letters (>= 2 letters), separated only by spaces, commas, hyphens or periods. */
function letterRuns(text: string, toks: Tok[]): Run[] {
  const runs: Run[] = [];
  let i = 0;
  while (i < toks.length) {
    if (!isLetterTok(toks[i]!) && !(isCapsGroup(toks[i]!) && (isLetterTok(toks[i - 1] ?? ({ norm: "xx" } as Tok)) || isLetterTok(toks[i + 1] ?? ({ norm: "xx" } as Tok))))) {
      i++;
      continue;
    }
    let j = i;
    let letters = toks[i]!.norm;
    while (j + 1 < toks.length) {
      const gap = text.slice(toks[j]!.end, toks[j + 1]!.start);
      const next = toks[j + 1]!;
      if (!/^[\s,.\-–—]*$/.test(gap)) break;
      if (isLetterTok(next) || (isCapsGroup(next) && isLetterTok(toks[j]!))) {
        letters += next.norm;
        j++;
      } else break;
    }
    // "I" alone or "a" alone are words, not spellings.
    if (letters.length >= 2 && !(j === i && !isCapsGroup(toks[i]!))) runs.push({ first: i, last: j, letters });
    i = j + 1;
  }
  return runs;
}

const seqAt = (toks: Tok[], i: number, seq: string[]) => seq.every((s, k) => toks[i + k]?.norm === s);

interface SlotName {
  name: string; // original text span
  first: number;
  last: number;
  thirdParty: boolean;
  /** Explicitly the speaker's own name ("my name is", "I'm", "call me"). */
  own: boolean;
}

/** All naming statements in order, with the name slot that follows each cue. */
function namingSlots(text: string, toks: Tok[], runs: Run[]): SlotName[] {
  const inRun = (k: number) => runs.some((r) => k >= r.first && k <= r.last);
  const slots: SlotName[] = [];
  for (let i = 0; i < toks.length; i++) {
    const cue = CUES.find((c) => seqAt(toks, i, c));
    if (!cue) continue;
    // "name" alone only as "name's X" (normalized "names") or "name X" after "my"/"first".
    if (cue.length === 1 && cue[0] === "name" && !(toks[i - 1]?.norm === "first" || toks[i - 1]?.norm === "my")) continue;
    let k = i + cue.length;
    // Who is being named: the tokens just before the cue.
    const before = toks.slice(Math.max(0, i - 3), i).map((t) => t.norm);
    const after = toks.slice(k, k + 2).map((t) => t.norm);
    const aboutOther =
      before.some((w) => RELATIONS.has(w) || THIRD_PERSON.has(w)) ||
      (cue[0] === "this" && (after[0] === "my" ? RELATIONS.has(after[1] ?? "") : RELATIONS.has(after[0] ?? ""))) ||
      after.some((w) => RELATIONS.has(w));
    while (k < toks.length && FILLERS.has(toks[k]!.norm) && !inRun(k)) k++;
    // "this is my friend Emily": skip the relation words to reach the other person's name.
    if (aboutOther) while (k < toks.length && (POSSESSIVES.has(toks[k]!.norm) || RELATIONS.has(toks[k]!.norm))) k++;
    const start = k;
    while (k < toks.length && k - start < 3 && !inRun(k) && !STOP_AFTER_NAME.has(toks[k]!.norm) && !NOT_A_NAME.has(toks[k]!.norm)) {
      if (k > start && /[,.;!?]/.test(text.slice(toks[k - 1]!.end, toks[k]!.start))) break;
      k++;
    }
    const own = !aboutOther && (cue[0] === "my" || cue[0] === "i" || cue[0] === "im" || cue[0] === "call" || before.includes("my"));
    if (k > start) slots.push({ name: text.slice(toks[start]!.start, toks[k - 1]!.end), first: start, last: k - 1, thirdParty: aboutOther, own });
    i = Math.max(i, k - 1);
  }
  return slots;
}

/** Bare answer: 1-3 non-filler words and nothing else (e.g. "Priya." or "Uh, Anjali."). */
function bareName(text: string, toks: Tok[], runs: Run[]): SlotName | null {
  const idx = toks.map((_, i) => i).filter((i) => !FILLERS.has(toks[i]!.norm) && !runs.some((r) => i >= r.first && i <= r.last));
  if (idx.length === 0 || idx.length > 3) return null;
  if (idx.some((i) => NOT_A_NAME.has(toks[i]!.norm) || RELATIONS.has(toks[i]!.norm) || THIRD_PERSON.has(toks[i]!.norm))) return null;
  if (idx.some((i, n) => n > 0 && i !== idx[n - 1]! + 1)) return null;
  return { name: text.slice(toks[idx[0]!]!.start, toks[idx.at(-1)!]!.end), first: idx[0]!, last: idx.at(-1)!, thirdParty: false, own: false };
}

/** Minimum token probability over a character span of the combined transcript. */
function spanProbs(probs: Array<[number, number, number]> | null, start: number, end: number): number | null {
  if (!probs) return null;
  const hit = probs.filter(([a, b]) => a < end && b > start).map(([, , p]) => p);
  return hit.length ? Math.min(...hit) : null;
}

function tokenSpans(turns: NameTurn[]): { text: string; probs: Array<[number, number, number]> | null } {
  let text = "";
  let probs: Array<[number, number, number]> | null = [];
  for (const [n, t] of turns.entries()) {
    if (n > 0) text += " ";
    const base = text.length;
    const lp = t.logprobs;
    if (lp?.length && lp.every((l) => typeof l.token === "string") && lp.map((l) => l.token).join("") === t.transcript) {
      let off = base;
      for (const l of lp) {
        probs?.push([off, off + l.token!.length, Math.exp(l.logprob)]);
        off += l.token!.length;
      }
    } else probs = null; // no reliable token alignment: confidence unknown
    text += t.transcript;
  }
  return { text, probs };
}

const capitalize = (letters: string) => letters.charAt(0).toUpperCase() + letters.slice(1).toLowerCase();

/**
 * Picks the turns that make up the current answer: the latest turn, plus the
 * previous adjacent turn when the latest only continues it (letters only, a
 * correction such as "Actually, S-A-R-A-H", or the previous turn ended on a cue).
 */
export function currentAnswerTurns(turns: NameTurn[]): NameTurn[] {
  const latest = turns.at(-1);
  if (!latest) return [];
  const chain = [latest];
  // A spelling with pauses can take several turns: "Emily, E," "M, I," "L, Y." Each earlier one must lead into the next.
  for (let i = turns.length - 2; i >= 0 && chain.length < MAX_ANSWER_TURNS; i--) {
    const prev = turns[i]!, next = chain[0]!;
    if (prev.userTurnSeq !== next.userTurnSeq - 1 || !continues(prev, next, next === latest)) break;
    chain.unshift(prev);
  }
  return chain;
}
/** Turns one answer can take, letters in groups included. */
const MAX_ANSWER_TURNS = 4;
/** `next` only continues `prev`: letters without a new name, or `prev` ended on a cue or in letters. */
function continues(prev: NameTurn, next: NameTurn, latest: boolean): boolean {
  const lt = tokenize(next.transcript);
  const lr = letterRuns(next.transcript, lt);
  const hasName = namingSlots(next.transcript, lt, lr).length > 0 || (lr.length === 0 && bareName(next.transcript, lt, lr) !== null);
  const pt = tokenize(prev.transcript);
  const prevEndsOnCue = CUES.some((c) => c.every((s, k) => pt[pt.length - c.length + k]?.norm === s));
  const prevEndsInLetters = letterRuns(prev.transcript, pt).some((r) => r.last === pt.length - 1);
  // Further back, only letters lead on: an older sentence that ended on a cue was answered by the turn after it.
  const lettersOnly = lr.length > 0 && !hasName;
  // "Emily, E," ends in the first letter of a spelling, which is no run of letters yet.
  const prevEndsInALetter = prevEndsInLetters || (pt.length > 1 && pt.at(-1)!.norm.length === 1 && /,\s*$/.test(prev.transcript));
  return latest ? lettersOnly || prevEndsOnCue || (prevEndsInLetters && lr.length > 0) : lettersOnly && (prevEndsInALetter || prevEndsOnCue);
}

/**
 * `about: "other"` (TASK-003D): the question is about somebody other than the
 * person speaking, so "her name is Lucia" is the answer and "my name is
 * Maria" is not. The default is the applicant speaking about themselves.
 */
export function resolveNameEvidence(allTurns: NameTurn[], opts: { about?: "speaker" | "other" } = {}): NameResolution {
  const other = opts.about === "other";
  const turns = currentAnswerTurns(allTurns);
  const base: Omit<NameResolution, "status" | "reason"> = {
    candidate: null, source: null, spoken: null, spelled: null, conflict: false, statement: null, uncertainLetters: [], turnSeqs: turns.map((t) => t.userTurnSeq),
  };
  if (turns.length === 0) return { ...base, status: "none", reason: "no_user_turn" };
  const { text, probs } = tokenSpans(turns);
  const toks = tokenize(text);
  const runs = letterRuns(text, toks);
  const slots = namingSlots(text, toks, runs);
  const selfSlots = slots.filter((s) => (other ? !s.own : !s.thirdParty));
  const mentionsApplicant = toks.some((t) => t.norm === "applicant" || t.norm === "applicants");
  // The last naming statement about the applicant wins (corrections); with no
  // naming statement at all, a bare short answer counts ("Priya.").
  const slot = (mentionsApplicant && !other ? slots : selfSlots).at(-1) ?? (slots.length === 0 ? bareName(text, toks, runs) : null);
  // The spelling that belongs to the answer: the last run (after the slot, or on
  // its own), unless it directly follows someone else's name (their spelling).
  const owner = (r: Run) => slots.filter((x) => x.last < r.first).at(-1);
  const run = runs.filter((r) => (!slot || r.first > slot.last || runs.length === 1) && (other ? !owner(r)?.own : !owner(r)?.thirdParty)).at(-1) ?? null;

  if (!slot && !run) {
    if (slots.length > 0 && slots.every((s) => (other ? s.own : s.thirdParty))) return { ...base, status: "third_party", reason: "third_party" };
    return { ...base, status: "none", reason: "no_name_statement" };
  }
  const spoken = slot?.name ?? null;
  const spelled = run ? run.letters.toUpperCase() : null;
  const statement = slot ? (slots.includes(slot) ? "cue" : "bare") : "spelling_only";
  const res: Omit<NameResolution, "status" | "reason"> = { ...base, spoken, spelled, statement };

  if (run) {
    // Letter-level confidence: which letters were transcribed unreliably.
    const uncertain: number[] = [];
    let pos = 0;
    for (let k = run.first; k <= run.last; k++) {
      const t = toks[k]!;
      const p = spanProbs(probs, t.start, t.end);
      for (let n = 0; n < t.norm.length; n++) {
        pos++;
        if (p !== null && p < LETTER_MIN_PROB) uncertain.push(pos);
      }
    }
    const spokenLetters = spoken ? lettersOf(spoken) : null;
    const conflict = spokenLetters !== null && spokenLetters !== run.letters;
    if (uncertain.length) return { ...res, conflict, uncertainLetters: uncertain, status: "ambiguous", reason: "letters_uncertain" };
    // Spelling stops early (spoken "Surbhi", spelled "S-U-R-B"): incomplete, do not guess the rest.
    if (spokenLetters && conflict && spokenLetters.startsWith(run.letters)) {
      return { ...res, conflict, uncertainLetters: [run.letters.length + 1], status: "ambiguous", reason: "spelling_incomplete" };
    }
    // Spelling wins; keep the spoken form when it is the same letters (preserves
    // spaces, hyphens, apostrophes and casing: "Mary-Ann", "O'Brien").
    const candidate = spokenLetters === run.letters ? spoken! : capitalize(run.letters);
    return { ...res, conflict, candidate, source: "spelled", status: "resolved", reason: conflict ? "spelling_overrides_spoken" : "spelled" };
  }

  // Spoken only: the name tokens themselves must be confident.
  const p = spanProbs(probs, toks[slot!.first]!.start, toks[slot!.last]!.end);
  if (p !== null && p < SPOKEN_NAME_MIN_PROB) return { ...res, status: "ambiguous", reason: "spoken_name_uncertain" };
  return { ...res, candidate: spoken, source: "spoken", status: "resolved", reason: "spoken" };
}

/** Same letters, ignoring case, accents, spaces, hyphens and apostrophes. */
export function sameName(a: string, b: string): boolean {
  return lettersOf(a) === lettersOf(b) && lettersOf(a).length > 0;
}

/** "S-U-R-B-H-I" for read-backs. */
export function spellOut(name: string): string {
  return [...lettersOf(name).toUpperCase()].join("-");
}

/** Human hint for which letters to repeat, e.g. "the last two letters" or "letter 3". */
export function letterHint(positions: number[], total: number | null): string {
  if (positions.length === 0) return "the spelling";
  const sorted = [...new Set(positions)].sort((a, b) => a - b);
  if (total && sorted.length >= 2 && sorted.at(-1) === total && sorted.every((p, i) => i === 0 || p === sorted[i - 1]! + 1)) {
    return sorted.length === 2 ? "the last two letters" : `the last ${sorted.length} letters`;
  }
  if (total && sorted.length === 1 && sorted[0] === total + 1) return "the rest of the spelling";
  return sorted.length === 1 ? `letter ${sorted[0]}` : `letters ${sorted.join(", ")}`;
}

import type { UtteranceTurn } from "../harness/confirmation-evidence";
import { LETTER_MIN_PROB, resolveNameEvidence } from "../harness/name-evidence";
import type { TokenLogprob } from "../transcript/quality";

/**
 * A name spelled over as many turns as it takes: "Emily E" "M, I" "L Y" "No, N" "That's it." One collection belongs to one
 * question of one person and one change being asked about (its key), and dies with it.
 *
 * Nothing here decides an answer. Every letter keeps its place and its own confidence. A part that was not understood stays a
 * gap with its place, and the user is asked for exactly that part; no letter and no position is ever inferred. When the spelling
 * is complete, it is handed to the name resolver as one turn, and from there it goes through grounding, read-back and a yes.
 */
export interface Letter { ch: string; p: number | null }
type Slot = Letter | { gap: true };
const isGap = (s: Slot): s is { gap: true } => "gap" in s;

/** What to ask next. Positions are 1-based. */
export type SpellingAsk =
  | { kind: "go_on" }
  | { kind: "gap"; before: string[] }
  | { kind: "positions"; at: number[] }
  | { kind: "too_many"; name: string }
  /** Letters for a gap that fit in more than one way, or in none: the whole name is spelled again. */
  | { kind: "unresolved" }
  | { kind: "too_long" };

/** Beyond this a name is typed on screen: names on the form have at most 50 characters. */
export const MAX_LETTERS = 40;
/** Turns about one spelling. Every one of them is answered, so this ends a conversation that does not get anywhere. */
export const MAX_SPELLING_TURNS = 30;

const END = /^(?:(?:okay|ok|yes|yeah|so|and|thats?) )*(?:thats? it|thats? all|that is (?:it|all)|done|im done|i am done|finished|thats? (?:the whole name|everything|the name)|the end)(?: thanks?| thank you)?$/;
const RESTART = /\b(?:start (?:over|again)|from the (?:beginning|start)|let me start again|start from the beginning)\b/;
const CORRECTS = new Set(["no", "not", "sorry", "wait", "actually", "mean", "oops"]);
const AROUND = new Set(["um", "uh", "and", "then", "okay", "ok", "the", "letter", "letters", "i", "its", "is", "next", "after", "that", "comma", "dash", "as", "in", "spelled", "spell", "spelt", "with", "a", "an"]);
/**
 * Letters as their names are sometimes transcribed ("Em", "Why"). Only taken in a turn that also has a single letter, so that
 * "you", "see" or "why" in a sentence never become letters.
 */
const NAMES: Record<string, string> = {
  ay: "A", bee: "B", cee: "C", dee: "D", ee: "E", ef: "F", eff: "F", gee: "G", aitch: "H", jay: "J", kay: "K", el: "L", ell: "L", em: "M", en: "N",
  pee: "P", cue: "Q", queue: "Q", ar: "R", ess: "S", tee: "T", vee: "V", ex: "X", why: "Y", wye: "Y", zee: "Z", zed: "Z",
};
const plain = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[’']/g, "");
const isLetter = (w: string) => /^\p{L}$/u.test(w);

interface Word { w: string; raw: string; p: number | null; at: number }
/** The words of a turn, each with the lowest probability of its tokens. Null where no probabilities came with it. */
function words(t: UtteranceTurn): Word[] {
  const text = t.transcript ?? "";
  const lp = t.logprobs?.length && t.logprobs.every((l) => typeof l.token === "string") && t.logprobs.map((l) => l.token).join("") === text ? t.logprobs : null;
  const out: Word[] = [];
  for (const m of text.matchAll(/[\p{L}\p{N}’']+/gu)) {
    let p: number | null = null;
    if (lp) {
      let at = 0;
      for (const l of lp) {
        const a = at, b = (at += l.token!.length);
        if (a < m.index! + m[0].length && b > m.index! && /[\p{L}\p{N}]/u.test(l.token!)) p = Math.min(p ?? 1, Math.exp(l.logprob));
      }
    }
    out.push({ w: plain(m[0]), raw: m[0], p, at: m.index! });
  }
  return out;
}

/** Whose name the question asks for: "my name is Emily" names the speaker, not somebody they help. */
export type About = "speaker" | "other";

type Piece = { letter: Letter } | { fix: true } | { twice: true };
/** The letters of a group, with corrections and "double". Null: something in it is no part of a spelling. */
function pieces(ws: readonly Word[]): Piece[] | null {
  const single = ws.some((x) => isLetter(x.w));
  const out: Piece[] = [];
  for (const x of ws) {
    if (isLetter(x.w)) out.push({ letter: { ch: x.raw.toUpperCase(), p: x.p } });
    else if (single && Object.hasOwn(NAMES, x.w)) out.push({ letter: { ch: NAMES[x.w]!, p: x.p } });
    else if (CORRECTS.has(x.w)) out.push({ fix: true });
    else if (x.w === "double") out.push({ twice: true });
    else if (!AROUND.has(x.w)) return null;
  }
  return out.some((x) => "letter" in x) ? out : null;
}
/** The letters themselves, with "double" applied, and whether one of them corrects the letter before. */
function lettersOf(ps: readonly Piece[]): { letters: Letter[]; fixes: boolean[] } {
  const letters: Letter[] = [], fixes: boolean[] = [];
  let fix = false, twice = false;
  for (const x of ps) {
    if ("fix" in x) { fix = true; continue; }
    if ("twice" in x) { twice = true; continue; }
    for (let n = 0; n < (twice ? 2 : 1); n++) { letters.push(x.letter); fixes.push(fix && n === 0); }
    fix = false;
    twice = false;
  }
  return { letters, fixes };
}
/** "Emily E", "My name is Emily, E M": the name in front of the first letter, if the letters begin with its first letter. */
function nameFirst(t: UtteranceTurn, ws: readonly Word[], about: About): { name: string; p: number | null; from: number } | null {
  const first = ws.findIndex((x) => isLetter(x.w));
  if (first <= 0 || ws.slice(0, first).every((x) => CORRECTS.has(x.w) || AROUND.has(x.w))) return null;
  // "Emily, spelled", "Emily, that's": the words that lead to the letters are no part of the name.
  let end = first;
  while (end > 0 && (AROUND.has(ws[end - 1]!.w) || ["thats", "spelled", "spelt"].includes(ws[end - 1]!.w))) end--;
  if (end === 0) return null;
  const before = (t.transcript ?? "").slice(0, ws[end]?.at ?? ws[first]!.at).replace(/[\s,.;:-]+$/, "");
  const r = resolveNameEvidence([{ userTurnSeq: t.userTurnSeq, transcript: before }], { about });
  if (r.status !== "resolved" || !r.spoken || plain(r.spoken)[0] !== ws[first]!.w) return null;
  return { name: r.spoken, p: Math.min(...ws.slice(0, first).map((x) => x.p ?? 1)), from: first };
}

/** Whether these words can belong to a spelling: letters alone, or a name followed by its letters. Punctuation does not matter. */
export function soundsSpelled(t: UtteranceTurn, about: About = "other"): boolean {
  const ws = words(t), text = plain(t.transcript ?? "").replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
  if (RESTART.test(text)) return false;
  const named = nameFirst(t, ws, about);
  return pieces(named ? ws.slice(named.from) : ws) !== null;
}
/** Only single letters and the words around them. */
export const onlyLetters = (text: string): boolean => {
  const ws = [...plain(text).matchAll(/[\p{L}\p{N}]+/gu)].map((m, i) => ({ w: m[0], raw: m[0], p: null, at: i }));
  return pieces(ws) !== null;
};

export class Spelling {
  spoken: { name: string; p: number | null } | null = null;
  private slots: Slot[] = [];
  done = false;
  turns = 0;
  /** Acknowledgements given so far, to keep later ones short. */
  acks = 0;
  /** Positions the user was asked to say again, and whether the last group had more letters than the name. */
  private asked: number[] = [];
  private tooMany = false;
  private unresolved = false;
  /** The newest user turn when the question for a missing part was heard to the end. Letters said before belong after the gap. */
  private gapHeardAfter: number | null = null;
  constructor(readonly key: string, readonly about: About = "other") {}

  get letters(): Letter[] {
    return this.slots.filter((s): s is Letter => !isGap(s));
  }
  /** As many letters as the name that was said, if one was. */
  get expected(): number | null {
    return this.spoken ? [...this.spoken.name].filter((c) => /\p{L}/u.test(c)).length : null;
  }
  get over(): boolean {
    return this.turns > MAX_SPELLING_TURNS || this.letters.length > MAX_LETTERS;
  }
  /** A turn while spelling could not be understood: what it said is a gap at its place, and is asked for. */
  missed(): void {
    if (!this.slots.length || !isGap(this.slots.at(-1)!)) this.slots.push({ gap: true });
    this.gapHeardAfter = null;
    this.done = false;
  }
  /** The question for the missing part was heard to the end, after the user's turn `turn`. */
  gapAskHeard(turn: number): void {
    if (this.slots.some(isGap)) this.gapHeardAfter = turn;
  }

  /** Takes one turn. False: it is no part of a spelling, and nothing changed. */
  take(t: UtteranceTurn): boolean {
    const text = plain(t.transcript ?? "").replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
    if (END.test(text)) {
      if (this.letters.length === 0) return false;
      this.turns++;
      this.done = true;
      return true;
    }
    if (RESTART.test(text)) { this.turns++; this.restart(); return true; }
    const ws = words(t), named = nameFirst(t, ws, this.about), ps = pieces(named ? ws.slice(named.from) : ws);
    if (!ps) return false;
    this.turns++;
    // The name again: everything said before about it is replaced.
    if (named) { this.restart(); this.spoken = { name: named.name, p: named.p }; }
    const { letters, fixes } = lettersOf(ps);
    this.done = false;
    this.tooMany = false;
    this.unresolved = false;
    if (this.asked.length && letters.length === this.asked.length && !fixes.some(Boolean)) return this.replaceAsked(letters);
    this.asked = [];
    // Only letters said after the question for the missing part was heard answer it. Letters said while the user did not know
    // about it yet go on after the gap: "Emily, E", (unclear), "L, Y" is E, ..., L, Y.
    if (this.slots.some(isGap) && this.gapHeardAfter !== null && t.userTurnSeq > this.gapHeardAfter) return this.fill(letters, fixes);
    return this.append(letters, fixes);
  }

  private restart() {
    this.gapHeardAfter = null;
    this.slots = [];
    this.asked = [];
    this.tooMany = false;
    this.done = false;
  }
  private replaceAsked(letters: Letter[]): true {
    const at = this.asked;
    let i = 0, n = 0;
    this.slots = this.slots.map((s) => (isGap(s) ? s : at.includes(++n) ? letters[i++]! : s));
    this.asked = [];
    return true;
  }
  /**
   * Letters said after the question for a gap. Every way they can fit is considered: as said, or with letters at either edge
   * said again ("E, M, I" after "E"). A letter next to the gap that looks like a repeat may be a double letter ("Anna"), so a
   * reading is taken only if it is the only one that can be right. A reading shorter than the name leaves the rest of the gap
   * open after the new letters. No reading, or more than one: the whole name is spelled again. Nothing is dropped or reordered.
   */
  private fill(letters: Letter[], fixes: boolean[]): true {
    const at = this.slots.findIndex(isGap), before = this.slots.slice(0, at) as Letter[], after = this.slots.slice(at + 1).filter((s): s is Letter => !isGap(s));
    const want = this.expected, same = (a: readonly Letter[], b: readonly Letter[]) => a.length === b.length && a.every((l, i) => l.ch === b[i]!.ch);
    if (fixes.some(Boolean)) return this.cannotPlace();
    // The whole name again, from its first letter, with nothing left out: it replaces everything.
    if (want !== null && letters.length === want && before.length > 0 && letters[0]!.ch === before[0]!.ch) { this.slots = [...letters]; this.gapHeardAfter = null; return true; }
    const readings: Letter[][] = [];
    for (let kb = 0; kb <= Math.min(before.length, letters.length); kb++) {
      if (!same(letters.slice(0, kb), before.slice(before.length - kb))) continue;
      for (let ka = 0; ka <= Math.min(after.length, letters.length - kb); ka++) {
        if (!same(letters.slice(letters.length - ka), after.slice(0, ka))) continue;
        const insert = letters.slice(kb, letters.length - ka);
        if (insert.length > 0 && !readings.some((r) => same(r, insert))) readings.push(insert);
      }
    }
    // With the name's length: only readings that are not too long. Without it: only the letters as said, and only if they
    // cannot overlap at all.
    const possible = want === null ? (readings.length === 1 ? readings : []) : readings.filter((r) => before.length + r.length + after.length <= want);
    if (possible.length !== 1) return this.cannotPlace();
    const insert = possible[0]!, short = want !== null && before.length + insert.length + after.length < want;
    this.slots = [...this.slots.slice(0, at), ...insert, ...(short ? [{ gap: true } as const] : []), ...this.slots.slice(at + 1)];
    this.gapHeardAfter = null;
    return true;
  }
  /** The letters cannot be placed for sure: everything is spelled again, so that no letter ends up in the wrong place. */
  private cannotPlace(): true {
    this.slots = [];
    this.asked = [];
    this.gapHeardAfter = null;
    this.unresolved = true;
    return true;
  }
  private append(letters: Letter[], fixes: boolean[]): true {
    // After a gap the length of the name says nothing yet: the letters go on, and the gap is asked for.
    if (this.slots.some(isGap)) {
      letters.forEach((l, i) => { if (fixes[i] && this.slots.length && !isGap(this.slots.at(-1)!)) this.slots.pop(); this.slots.push(l); });
      return true;
    }
    const old = this.letters;
    const next = [...old];
    letters.forEach((l, i) => { if (fixes[i] && next.length) next.pop(); next.push(l); });
    const want = this.expected;
    if (want !== null && next.length > want) {
      // The whole name again, from its first letter.
      if (letters.length === want && !fixes.some(Boolean)) { this.slots = [...letters]; return true; }
      // "E, M, I" then "I, L, Y": the overlap is said twice. Only if that gives exactly the name's length.
      for (let k = Math.min(old.length, letters.length); k > 0; k--) {
        if (old.length + letters.length - k === want && letters.slice(0, k).every((l, i) => l.ch === old[old.length - k + i]!.ch)) { this.slots = [...old, ...letters.slice(k)]; return true; }
      }
      this.tooMany = true;
      return true;
    }
    this.slots = next;
    return true;
  }

  /** Complete: no gap, no doubtful letter, and the user said so or there are as many letters as in the name they said. */
  get ready(): boolean {
    const n = this.letters.length;
    return n > 0 && !this.tooMany && !this.unresolved && !this.over && !this.slots.some(isGap) && this.doubtful().length === 0 && (this.done || (this.expected !== null && n === this.expected));
  }
  /** Positions of letters heard with too little confidence. */
  private doubtful(): number[] {
    return this.letters.flatMap((l, i) => (l.p !== null && l.p < LETTER_MIN_PROB ? [i + 1] : []));
  }
  /** What the user is asked next. Asking for positions remembers them, so that the next letters replace exactly those. */
  next(): SpellingAsk {
    if (this.over) return { kind: "too_long" };
    if (this.unresolved) { this.unresolved = false; return { kind: "unresolved" }; }
    if (this.tooMany) { this.tooMany = false; this.slots = []; this.asked = []; return { kind: "too_many", name: this.spoken?.name ?? "" }; }
    const gap = this.slots.findIndex(isGap);
    if (gap >= 0) return { kind: "gap", before: (this.slots.slice(0, gap) as Letter[]).map((l) => l.ch) };
    const n = this.letters.length, complete = this.done || (this.expected !== null && n >= this.expected);
    const unsure = this.doubtful();
    if (complete && unsure.length) { this.asked = unsure; return { kind: "positions", at: unsure }; }
    return { kind: "go_on" };
  }
  /** "E, M, I", with "..." where something is missing. */
  get said(): string {
    return this.slots.map((s) => (isGap(s) ? "..." : s.ch)).join(", ");
  }
  /** The whole spelling as one turn, for the name resolver: the spoken name, then the letters, each with its own probability. */
  asTurn(seq: number): UtteranceTurn {
    const parts: TokenLogprob[] = [];
    const add = (token: string, p: number | null) => parts.push({ token, logprob: Math.log(p ?? 1) });
    if (this.spoken) { add(this.spoken.name, this.spoken.p); add(", ", 1); }
    this.letters.forEach((l, i) => { if (i) add(", ", 1); add(l.ch, l.p); });
    const transcript = parts.map((x) => x.token).join("");
    return { userTurnSeq: seq, status: "completed", transcript, logprobs: parts, quality: { empty: false, unexpectedScripts: [], minTokenProb: Math.min(...parts.map((x) => Math.exp(x.logprob))), lowConfidence: false, uncertain: false, reasons: [] } };
  }
}

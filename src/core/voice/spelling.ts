import type { UtteranceTurn } from "../harness/confirmation-evidence";
import { resolveNameEvidence } from "../harness/name-evidence";
import type { TokenLogprob } from "../transcript/quality";

/**
 * A name spelled over as many turns as it takes: "E." "M." "No, N." "That's it." One collection belongs to one question of one
 * person (its key) and dies with it. Nothing here decides anything: when the spelling is complete, it is handed to the name
 * resolver as one turn, with each letter's own confidence, and from there goes through grounding, read-back and the user's yes.
 */
export interface Letter { ch: string; p: number | null }

const END = /^(?:(?:okay|ok|yes|so|and) )*(?:thats? it|thats? all|that is (?:it|all)|done|im done|i am done|finished|thats (?:the whole name|everything)|the end)(?: thanks?| thank you)?$/;
const RESTART = /\b(?:start (?:over|again)|from the (?:beginning|start)|let me start again)\b/;
const CORRECTS = new Set(["no", "not", "sorry", "wait", "actually", "mean"]);
const AROUND = new Set(["um", "uh", "and", "then", "okay", "ok", "the", "letter", "i", "its", "is", "next", "after", "that"]);
const plain = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[’']/g, "");

/** The words of a turn, each with the lowest probability of its tokens. Null where no probabilities came with it. */
function words(t: UtteranceTurn): { w: string; raw: string; p: number | null }[] {
  const text = t.transcript ?? "";
  const lp = t.logprobs?.length && t.logprobs.every((l) => typeof l.token === "string") && t.logprobs.map((l) => l.token).join("") === text ? t.logprobs : null;
  const out: { w: string; raw: string; p: number | null }[] = [];
  for (const m of text.matchAll(/[\p{L}\p{N}’']+/gu)) {
    let p: number | null = null;
    if (lp) {
      let at = 0;
      for (const l of lp) {
        const a = at, b = (at += l.token!.length);
        if (a < m.index! + m[0].length && b > m.index! && /[\p{L}\p{N}]/u.test(l.token!)) p = Math.min(p ?? 1, Math.exp(l.logprob));
      }
    }
    out.push({ w: plain(m[0]), raw: m[0], p });
  }
  return out;
}
const isLetter = (w: string) => /^\p{L}$/u.test(w);
/** Only single letters and the words around them: what may be said while spelling. */
export const onlyLetters = (text: string): boolean => {
  const w = [...plain(text).matchAll(/[\p{L}\p{N}]+/gu)].map((m) => m[0]);
  return w.some(isLetter) && w.every((x) => isLetter(x) || CORRECTS.has(x) || AROUND.has(x) || x === "double");
};

export class Spelling {
  spoken: { name: string; p: number | null } | null = null;
  letters: Letter[] = [];
  done = false;
  constructor(readonly key: string) {}

  /** Takes one turn. False: it is no part of a spelling, and nothing changed. */
  take(t: UtteranceTurn): boolean {
    const text = plain(t.transcript ?? "").replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
    if (END.test(text)) { if (this.letters.length === 0) return false; this.done = true; return true; }
    if (RESTART.test(text)) { this.letters = []; this.done = false; return true; }
    const w = words(t), first = w.findIndex((x) => isLetter(x.w));
    if (first < 0) return false;
    // "Emily, E," says the name, then begins to spell it. Only at the start of a turn, and only a name the resolver finds.
    let from = 0;
    if (first > 0 && !w.slice(0, first).every((x) => CORRECTS.has(x.w) || AROUND.has(x.w))) {
      // Only the words in front of the first letter can be the name.
      const before = (t.transcript ?? "").slice(0, [...(t.transcript ?? "").matchAll(/[\p{L}\p{N}’']+/gu)][first]!.index);
      const r = resolveNameEvidence([{ userTurnSeq: t.userTurnSeq, transcript: before.replace(/[\s,.;:-]+$/, "") }], { about: "other" });
      if (!r.spoken) return false;
      this.spoken = { name: r.spoken, p: Math.min(...w.slice(0, first).map((x) => x.p ?? 1)) };
      this.letters = [];
      this.done = false;
      from = first;
    }
    const rest = w.slice(from);
    if (!rest.every((x) => isLetter(x.w) || CORRECTS.has(x.w) || AROUND.has(x.w) || x.w === "double")) return false;
    let replace = false, twice = false;
    for (const x of rest) {
      if (CORRECTS.has(x.w)) { replace = this.letters.length > 0; continue; }
      if (x.w === "double") { twice = true; continue; }
      if (!isLetter(x.w)) continue;
      if (replace) this.letters.pop();
      replace = false;
      const l = { ch: x.raw.toUpperCase(), p: x.p };
      this.letters.push(...(twice ? [l, l] : [l]));
      twice = false;
    }
    this.done = false;
    return true;
  }
  /** Complete: the user said so, or as many letters as the name they said has. */
  get ready(): boolean {
    return this.letters.length > 0 && (this.done || (this.spoken !== null && this.letters.length >= [...this.spoken.name].filter((c) => /\p{L}/u.test(c)).length));
  }
  /** "E, M, I" */
  get said(): string {
    return this.letters.map((l) => l.ch).join(", ");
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

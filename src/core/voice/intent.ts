import { normalizeWords } from "../harness/confirmation-evidence";

/**
 * Agreeing or asking for a change? "Correct" is both: "that's correct" agrees, "correct my pay" asks. Whether an agreement is an
 * answer, a confirmation or nothing is decided by the conversation from what was asked; here it is only never a wish to change.
 */
const NEGATED = /\b(?:dont|do not|doesnt|does not|didnt|never|no|not|nothing(?: else)?|without)(?: (?:need|want|have|like))?(?: to)? (?:change|changes|fix|update)\b/g;
const IS = new Set("is thats its are be was were looks sounds seems all yes yeah yep absolutely totally perfectly completely entirely quite exactly still also theyre".split(" "));
/** What may follow a "correct" that agrees, without a comma. */
const AFTER_AGREEING = new Set("yes yeah yep right thats thank thanks and so but i im we he she they go lets please for as too now sir maam okay ok exactly absolutely".split(" "));
const ASKS = new Set("to you please lets can could would must ill".split(" "));
const WRONG = /\b(?:not|isnt|arent|wasnt|werent)(?: (?:quite|really|entirely|completely|totally|all))? correct\b/;

/** "correct" as something to do. */
function correctIt(w: readonly string[], i: number): boolean {
  const before = w[i - 1], next = w[i + 1];
  const agrees = next === undefined || AFTER_AGREEING.has(next) || (["that", "this", "it", "everything"].includes(next) && ["is", "was", "looks", "sounds"].includes(w[i + 2] ?? ""));
  if (before !== undefined && ASKS.has(before)) return true;
  // "Yes, correct my pay": only "yes" itself can stand in front of both.
  if (before !== undefined && IS.has(before) && !["yes", "yeah", "yep"].includes(before)) return false;
  return !agrees;
}
/** The user asks to change something they said before, or says that it is not correct. */
export function wantsChange(said: string): boolean {
  return said.split(/[,.;!?]+/).some((clause) => {
    const text = normalizeWords(clause).join(" ");
    if (WRONG.test(text)) return true;
    const w = text.replace(NEGATED, " ").trim().split(/\s+/);
    return w.some((x, i) => ["change", "fix", "update"].includes(x) || (x === "correct" && correctIt(w, i)));
  });
}

const FILLER = /^(?:(?:no|okay|ok|oh|um|uh|well|actually|sorry|please|just|you can|lets) )+/;
const OFF = /^(?:never ?mind(?: (?:that|it|about it|about that))?|forget (?:it|that|about (?:it|that))|(?:leave|keep) (?:it|that)(?: (?:alone|there|as|the way|how|like)\b.*)?|cancel(?: (?:it|that|the change))?|skip (?:it|that)|(?:dont|do not) change (?:it|that|anything)|no changes?|(?:okay|ok|no|thanks|thank you|please))$/;
/** The user no longer wants the change they asked for. Only when that is all they say. */
export function callsOff(said: string): boolean {
  const clauses = said.split(/[,.;!]+/).map((c) => normalizeWords(c).join(" ")).filter(Boolean);
  return clauses.length > 0 && !said.includes("?") && clauses.every((c) => OFF.test(c.replace(FILLER, ""))) && clauses.some((c) => !/^(?:okay|ok|no|thanks|thank you|please)$/.test(c));
}

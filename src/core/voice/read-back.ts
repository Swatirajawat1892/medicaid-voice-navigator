import type { FieldView } from "../application/view";
import { normalizeWords } from "../harness/confirmation-evidence";
import { spellOut } from "../harness/name-evidence";
import { US_STATES } from "../form-engine/value-normalizer";
import { matchChoices, STREET } from "./grounding";
import { mentions, plainWords } from "./prompts";
import { readAmounts, readDates, readDigits, readEmails, readPayBasis, spokenNumber } from "./speech";

/**
 * What the assistant says to check a value, and whether a reply really said
 * it. Both are deterministic. A reply counts only if it said this value
 * completely, for the right person and entry, and no other value.
 */
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** The stored display ("03/14/1988", "$850.00 gross") as it should be spoken. */
export function speakable(field: Pick<FieldView, "dataType">, display: string): string {
  switch (field.dataType) {
    case "date": {
      const p = display.split("/");
      return p.length === 3 ? `${MONTHS[Number(p[0]) - 1]} ${Number(p[1])}, ${p[2]}` : p.length === 2 ? `${MONTHS[Number(p[0]) - 1]} ${p[1]}` : display;
    }
    case "money": return display.replace(/\.00\b/, "").replace(/ gross$/, " before taxes");
    case "multi_select": case "record_refs": return display.split("; ").join(", and ");
    default: return display;
  }
}

const VERBS = "Do|Does|Did|Is|Are|Was|Were|Will|Has|Have|Should|Would|Can";
/**
 * "Do you want health coverage?" + no -> "you do not want health coverage".
 * `names`: people whose names can be the subject. Null when the sentence
 * cannot be turned around safely.
 */
export function statement(question: string, answer: boolean, names: readonly string[]): string | null {
  const q = question.replace(/\s*\([^)]*\)\s*$/, "").trim();
  const thing = /^(Is|Are) ((?:your|[\p{L}' ]+?['’]s) [a-z]+(?: [a-z]+)?) (different [^?]+)\?$/u.exec(q);
  if (thing) return `${thing[2]} ${thing[1]!.toLowerCase()} ${answer ? "" : "not "}${thing[3]}`;
  const subjects = ["you", "the contact person", "an authorized representative", "the household", "this person", "Person 1", ...names].sort((a, b) => b.length - a.length).map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const m = new RegExp(`^(${VERBS}) (${subjects.join("|")}) ([^?]+)\\?$`).exec(q);
  if (m) return `${m[2]} ${m[1]!.toLowerCase()} ${answer ? "" : "not "}${m[3]}`;
  const any = new RegExp(`^(${VERBS}) (anyone|anybody)((?: (?:in|on|listed on) (?:the household|this application))?) ([^?]+)\\?$`).exec(q);
  if (any) return `${answer ? "someone" : "no one"}${any[3]} ${any[1]!.toLowerCase()} ${any[4]}`;
  return null;
}

/** The question without its list of choices or side remarks. */
const shortQuestion = (q: string) => q.replace(/\s+Choose all that apply[^.?]*[.?]?/i, "").trim();

export interface ReadBack {
  /** What the assistant has to say. */
  sentence: string;
  field: Pick<FieldView, "dataType" | "question" | "choices" | "spellBack">;
  display: string;
  /** Whose answer, or which entry, if the sentence has to say it. */
  who: string | null;
  /** Names the sentence contains, and names that would make it about somebody or something else. */
  names: string[];
  others: string[];
  /** Several answers read back together: only the sentence itself, word for word, counts. */
  group?: true;
}

export interface GroupItem {
  field: FieldView;
  display: string;
  label: string;
}
/** "I have for Daniel, Sample Bakery: pay of $900 before taxes; paid biweekly. Is that right?" */
export function buildGroupReadBack(items: readonly GroupItem[], names: readonly string[], who: string | null, others: readonly string[] = []): ReadBack {
  const parts = items.map((i) => {
    const value = speakable(i.field, i.display);
    return `${i.label} ${i.field.dataType === "enum" ? value.toLowerCase() : value}${i.field.spellBack ? `, spelled ${spellOut(i.display)}` : ""}`;
  });
  const sentence = `I have${who ? ` for ${who}` : ""}: ${parts.slice(0, -1).join("; ")}; and ${parts.at(-1)!}. Is that right?`;
  const words = plainWords(sentence);
  const all = [...new Set([...names, ...others, ...(who ?? "").split(", ").filter(Boolean)])];
  const first = items[0]!;
  return { sentence, field: first.field, display: items.map((i) => i.display).join("; "), who, names: all.filter((n) => mentions(words, n)), others: all.filter((n) => !mentions(words, n)), group: true };
}

/** `names`: all people. `who`: whose answer or which entry this is. `others`: further names, such as the other jobs. */
export function buildReadBack(field: FieldView, display: string, names: readonly string[], who: string | null, others: readonly string[] = []): ReadBack {
  const value = speakable(field, display);
  const write = (w: string | null): string => {
    const start = w ? `I have for ${w}: ` : "I have ";
    if (field.dataType === "boolean") {
      const s = statement(field.question, display === "Yes", names);
      return s ? `${w ? start : "I have: "}${s}. Is that right?` : `${w ? `For ${w}: ` : ""}${field.question} I have ${display.toLowerCase()}. Is that right?`;
    }
    if (field.spellBack) return `${start}${value}, spelled ${spellOut(display)}. Is that right?`;
    if (field.dataType === "email") return `${start}${value.replace("@", " at ").replace(/\./g, " dot ")}. Is that right?`;
    // "Husband" alone says nothing: repeat what it answers.
    if (["text", "integer"].includes(field.dataType)) return `${shortQuestion(field.question)} ${start}${value}. Is that right?`;
    return `${start}${value}. Is that right?`;
  };
  const said = plainWords(write(null));
  const missing = (who ?? "").split(", ").filter((x) => x && !mentions(said, x));
  const w = missing.length ? missing.join(", ") : null;
  const sentence = write(w);
  const words = plainWords(sentence);
  const all = [...new Set([...names, ...others, ...(who ?? "").split(", ").filter(Boolean)])];
  return { sentence, field, display, who: w, names: all.filter((n) => mentions(words, n)), others: all.filter((n) => !mentions(words, n) && !mentions(plainWords(field.question), n)) };
}

const letters = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const NEGATIVE = new Set(["no", "not", "dont", "doesnt", "didnt", "isnt", "arent", "wasnt", "werent", "wont", "hasnt", "havent", "never", "nobody", "without"]);
const CLOSING = /[,;]?\s*(?:is (?:that|this) (?:right|correct)|(?:right|correct)|did i get that right|does that sound right)\s*\?\s*$/i;

/** Words that may stand around a value without changing it. */
const AROUND = new Set("i have for is that right correct so thats it its the your you are youre spelled spell as and got okay ok thank thanks great a an im ive heard just to confirm check this name first last middle sure sorry".split(" "));

/** Only what is said about the value: after the last "I have", without the closing question and the owner's name. */
function valuePart(transcript: string, r: ReadBack): string {
  const at = transcript.toLowerCase().lastIndexOf("i have");
  let t = (at >= 0 ? transcript.slice(at + 6) : transcript).replace(CLOSING, "");
  for (const n of (r.who ?? "").split(", ").filter(Boolean)) t = t.replace(new RegExp(n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"), " ");
  return t.replace(/^\s*(?:for)?[\s,:]+/i, "");
}

/** Words and numbers in one notation: "one oh one", "1 0 1" and "101"; "5th" and "fifth"; "St." and "Street"; "OH 43004" and "Ohio 43004". */
function tokens(text: string): string[] {
  const states = text.replace(/\b([A-Z]{2})\b(?=,?\s+(?:\d|zip))/g, (m, c: string) => (US_STATES as Record<string, string>)[c] ?? m);
  const w = normalizeWords(states.replace(/(\d),(?=\d{3}\b)/g, "$1").replace(/[-–—/]/g, " ").replace(/(\d)(?!(?:st|nd|rd|th)\b)(\p{L})/giu, "$1 $2").replace(/(\p{L})(\d)/gu, "$1 $2")).map((x) => /^\d+(?:st|nd|rd|th)$/.test(x) ? x.replace(/\D+$/, "th") : (ORDINAL[x] ?? x));
  const digit = (x: string | undefined): string | null => (x === undefined ? null : /^\d$/.test(x) ? x : x === "oh" || x === "o" ? "0" : (DIGIT[x] ?? null));
  const out: string[] = [];
  for (let i = 0; i < w.length; i++) {
    let j = i;
    while (digit(w[j]) !== null) j++;
    if (j - i >= 2 && !["o", "oh"].includes(w[i]!)) {
      out.push(w.slice(i, j).map((x) => digit(x)!).join(""));
      i = j - 1;
      continue;
    }
    const n = spokenNumber(w, i);
    if (n) {
      out.push(String(n.value));
      i = n.next - 1;
    } else out.push(STREET[w[i]!] ?? w[i]!);
  }
  return out;
}
/** One notation for comparing two readings of a street or city. */
export const normalizeAddressWords = (s: string): string => tokens(s).join(" ");
const DIGIT: Record<string, string> = { zero: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9" };
const ORDINAL: Record<string, string> = { first: "1th", second: "2th", third: "3th", fourth: "4th", fifth: "5th", sixth: "6th", seventh: "7th", eighth: "8th", ninth: "9th", tenth: "10th" };
const ADDRESS_AROUND = new Set(["unit", "apartment", "suite", "number", "zip", "code", "county", "in", "and", "the", "is", "at"]);
const isNumber = (x: string) => /^\d+(?:th)?$/.test(x);
const same = <T,>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((x, i) => x === b[i]);
const inside = (whole: readonly string[], part: readonly string[]) => (part.length === 0 ? -1 : whole.findIndex((_, i) => part.every((x, k) => whole[i + k] === x)));

/** Runs of single letters: "E-M-I-L-Y", "E, M, I, L, Y". */
const SPELLED = /(?<![\p{L}\p{N}'’])\p{L}(?:[\s,.–—-]+\p{L}(?![\p{L}\p{N}'’]))+/gu;

/** The value as words, nothing else that could be a value. Words of the question are no contradiction. */
function onlyValue(said: string, display: string, r: ReadBack): boolean {
  const words = normalizeWords(said.replace(/[-–—/]/g, " "));
  const want = normalizeWords(display.replace(/[-–—/]/g, " "));
  const at = inside(words, want);
  if (at < 0) return false;
  const around = new Set([...AROUND, ...normalizeWords(r.field.question)]);
  return [...words.slice(0, at), ...words.slice(at + want.length)].every((w) => around.has(w));
}

/** Did this assistant reply say the value back? `transcript`: the provider's transcript of the reply. */
export function saysBack(transcript: string, r: ReadBack): boolean {
  // An explanation in front of it does not count.
  const all = plainWords(transcript).slice(-(plainWords(r.sentence).length + 8));
  if (all.length === 0) return false;
  // The right person and entry, and nobody else.
  if (r.names.some((n) => !mentions(all, n)) || r.others.some((n) => mentions(all, n))) return false;
  if (r.group) {
    const from = (s: string) => tokens(s.slice(Math.max(0, s.toLowerCase().lastIndexOf("i have"))).replace(CLOSING, ""));
    return transcript.toLowerCase().includes("i have") && same(from(transcript), from(r.sentence));
  }
  const said = valuePart(transcript, r);
  switch (r.field.dataType) {
    case "boolean": return saysDirection(transcript, r);
    case "date": {
      // Every date in it is this one.
      const want = readDates(speakable(r.field, r.display))[0];
      const heard = readDates(said);
      return want !== undefined && want.iso !== null && heard.length > 0 && heard.every((d) => d.iso === want.iso);
    }
    case "money": {
      const want = readAmounts(speakable(r.field, r.display))[0];
      const heard = readAmounts(said);
      if (want === undefined || (heard.length === 0 ? !(want === 0 && /\bzero\b/i.test(said)) : !same(heard, [want]))) return false;
      const basis = readPayBasis(said);
      return / gross$/.test(r.display) ? basis === "gross" : basis === null || basis === "gross";
    }
    case "integer": return same(tokens(said).filter(isNumber), tokens(r.display).filter(isNumber));
    case "phone": {
      const digits = (t: string) => readDigits(t).replace(/^1(?=\d{10}$)/, "");
      return digits(said) === digits(r.display);
    }
    case "email": {
      // Read out in pieces ("s one smith at example dot org") it has more than one reading; the value must be one of them.
      const heard = readEmails(said);
      return heard.includes(r.display.toLowerCase());
    }
    case "enum": case "multi_select": {
      // Exactly these choices. "Male or female?" names the value too, but asks instead of reading back.
      const shown = r.display.split("; ");
      const named = matchChoices(said, r.field.choices, {}).map((v) => r.field.choices.find((c) => c.value === v)!.label);
      return named.length === shown.length && shown.every((l) => named.includes(l)) && !normalizeWords(said).some((w) => NEGATIVE.has(w) && !normalizeWords(r.display).includes(w));
    }
    case "record_refs": return r.display.split("; ").every((x) => mentions(all, x));
    case "address": {
      const want = tokens(r.display).filter((x) => !ADDRESS_AROUND.has(x));
      const heard = tokens(said).filter((x) => !ADDRESS_AROUND.has(x));
      const at = inside(heard, want);
      // The whole address in one piece; no other number and no "or ..." next to it.
      return at >= 0 && [...heard.slice(0, at), ...heard.slice(at + want.length)].every((x) => !isNumber(x) && AROUND.has(x));
    }
    case "person_name": {
      const plain = said.normalize("NFKD").replace(/\p{M}/gu, "");
      const spelled = [...plain.matchAll(SPELLED)].map((m) => letters(m[0]));
      if (!onlyValue(plain.replace(SPELLED, " "), r.display, r)) return false;
      const want = letters(r.display);
      return spelled.length === 0 ? !r.field.spellBack || want.length < 2 : spelled.join("") === want;
    }
    default: return onlyValue(said, r.display, r);
  }
}

/** The same statement in the same direction. "Is that right?" alone is not a read-back. */
function saysDirection(transcript: string, r: ReadBack): boolean {
  const negatives = (w: readonly string[]) => w.filter((x) => NEGATIVE.has(x)).length;
  const core = r.sentence.replace(CLOSING, "");
  const at = transcript.toLowerCase().lastIndexOf("i have");
  const said = (at >= 0 ? transcript.slice(at) : transcript).replace(CLOSING, "");
  const fallback = /\? I have (yes|no)\.?$/i.exec(core);
  if (fallback) {
    const answer = normalizeWords(valuePart(transcript, r)).filter((w) => w !== "a" && w !== "an");
    const question = content(core.slice(0, fallback.index));
    const before = new Set(plainWords(transcript.slice(0, Math.max(0, transcript.toLowerCase().lastIndexOf("i have")))));
    return same(answer, [fallback[1]!.toLowerCase()]) && question.filter((w) => before.has(w)).length / question.length >= 0.85;
  }
  const want = content(core.replace(/^I have(?: for [^:]+)?:?/, ""));
  const heard = new Set(plainWords(said));
  return negatives(plainWords(core)) === negatives(plainWords(said)) && want.length > 0 && want.filter((w) => heard.has(w)).length / want.length >= 0.85;
}
const content = (s: string) => [...new Set(plainWords(s).filter((w) => !["a", "an", "the", "of", "in", "or", "and", "to", "this", "for", "on"].includes(w)))];

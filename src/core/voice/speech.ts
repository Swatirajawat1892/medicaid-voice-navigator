/**
 * Deterministic readers for what a transcript says: yes/no, numbers, amounts,
 * dates, digits, pay frequency, pay basis. They never guess: a reader returns
 * every distinct reading it finds, and the grounding policies decide whether
 * that is clear enough. English only.
 */
import { classifyAcknowledgement, normalizeWords } from "../harness/confirmation-evidence";

const UNITS: Record<string, number> = { zero: 0, oh: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const ORDINALS: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10, eleventh: 11, twelfth: 12, thirteenth: 13, fourteenth: 14, fifteenth: 15, sixteenth: 16, seventeenth: 17, eighteenth: 18, nineteenth: 19, twentieth: 20, thirtieth: 30 };
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const SHORT_MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };

export const wordsOf = normalizeWords;
const wordsWithHyphens = (t: string) => normalizeWords(t.replace(/[-–—]/g, " "));

/** True when the words of `phrase` occur in this order without gaps. */
export function hasPhrase(words: readonly string[], phrase: string): boolean {
  const p = normalizeWords(phrase);
  return p.length > 0 && words.some((_, i) => p.every((w, k) => words[i + k] === w));
}
const hasAny = (words: readonly string[], phrases: readonly string[]) => phrases.some((p) => hasPhrase(words, p));

// ---------------------------------------------------------------------------
// Yes / no as an ANSWER to a yes/no question (not as a confirmation).

const NO_WORDS = new Set(["no", "nope", "nah", "not", "never", "dont", "doesnt", "didnt", "isnt", "arent", "wasnt", "werent", "wont", "cant", "havent", "hasnt", "neither", "nobody", "none", "negative"]);
const YES_WORDS = new Set(["yes", "yeah", "yep", "yup", "correct", "absolutely", "definitely", "sure", "affirmative"]);
const YES_TAGS = /(?:^|\s)(?:i|we|he|she|they|it) (?:do|does|did|am|are|is|was|were|will|would|have|has)$/;
const UNSURE = ["maybe", "not sure", "i guess", "i think", "dont know", "do not know", "no idea", "probably", "perhaps", "kind of", "sort of", "unsure", "possibly", "dont remember", "do not remember", "it depends"];

export type Polarity = "yes" | "no" | "unclear";

/**
 * "no" words win over a single leading "yes" only when no yes word is there at
 * all; both together ("yes, no, wait") is unclear.
 */
export function readYesNo(text: string): Polarity {
  const words = normalizeWords(text);
  if (words.length === 0 || text.includes("?") || hasAny(words, UNSURE)) return "unclear";
  const no = words.some((w) => NO_WORDS.has(w));
  const yes = words.some((w) => YES_WORDS.has(w)) || (!no && YES_TAGS.test(words.join(" ")));
  return yes === no ? "unclear" : yes ? "yes" : "no";
}

/** Only a yes or a no, with at most courtesy words. Safe to act on without the model's reading. */
const NO_GLUE = new Set(["um", "uh", "well", "so", "okay", "ok", "thank", "thanks", "you", "please", "that", "thats", "is", "it", "all", "sir", "maam", "i", "we", "he", "she", "they", "do", "does", "did", "am", "are", "was", "will", "have", "has", "everyone", "everybody", "everything", "just", "us", "nothing", "else", "more"]);
export function readPlainYesNo(text: string): Polarity {
  const words = normalizeWords(text);
  const p = readYesNo(text);
  if (p === "yes") return classifyAcknowledgement(text).verdict === "affirmative" || words.every((w) => YES_WORDS.has(w) || NO_GLUE.has(w)) ? "yes" : "unclear";
  if (p === "no") return words.length <= 8 && words.every((w) => NO_WORDS.has(w) || NO_GLUE.has(w)) ? "no" : "unclear";
  return "unclear";
}

// ---------------------------------------------------------------------------
// Wanting to postpone or not answer

const LATER = ["skip it", "skip that", "skip this", "skip the", "skip for", "lets skip", "can we skip", "later", "come back", "dont know", "do not know", "not sure", "dont remember", "do not remember", "no idea", "skip to", "unsure", "id have to check", "have to look", "need to check", "cant remember"];
const BLANK = ["prefer not", "rather not", "dont want to say", "do not want to say", "dont want to answer", "do not want to answer", "leave it blank", "leave that blank", "leave blank", "dont have one", "do not have one", "doesnt have one", "does not have one", "dont have a", "doesnt have a", "there isnt one", "there is none", "none"];
export function readPostpone(text: string): { later: boolean; blank: boolean } {
  const words = normalizeWords(text);
  // As names or inside other sentences these mean something else ("My name is Skip").
  const alone = words.filter((w) => !["please", "um", "uh", "ill", "just"].includes(w)).join(" ");
  return { later: hasAny(words, LATER) || ["skip", "pass", "i pass"].includes(alone), blank: hasAny(words, BLANK) };
}

/**
 * The user wants to hear the current question (again): "What's the next
 * question?", "Continue.", "Ask me again." Only when that is all they said.
 * It is never an answer and never a wish to skip.
 */
const COURTESY = new Set(["um", "uh", "so", "okay", "ok", "well", "hey", "hello", "hi", "please", "sorry", "now", "and", "then", "just", "thanks", "thank", "alright", "excuse", "me"]);
const REPEAT = [
  /^(?:(?:so )?(?:what|whats|what is|what was|tell me|give me|ask me|read me|go to|lets go to|move to|move on to|i need|im waiting for|and) )?(?:the |my |your |that )?(?:next|last|current) (?:question|one|step|thing)$/,
  /^(?:what|whats|what is|what was|tell me|read me) (?:the|your|that) question(?: again)?$/,
  /^whats? (?:is )?next$/, /^what (?:do|did) you (?:need|want|ask)(?: to know| from me)?(?: next| now| again| me)?$/, /^what (?:comes|happens|should i answer) next$/, /^what else(?: do you need)?$/,
  /^(?:can|could|would|will) (?:you|we) (?:please )?(?:continue|go on|go ahead|move on|keep going|repeat(?: (?:that|it|the question|the last question|yourself))?|say (?:that|it) again|ask (?:me |that |it |the question )?again|read (?:that|it) again)$/,
  /^(?:continue|go on|go ahead|keep going|move on|lets continue|lets go on|lets move on|lets keep going|proceed|carry on|next|im ready|ready)$/,
  /^(?:repeat|repeat (?:that|it|the question|the last question)|say (?:that|it|the question) again|ask (?:me |that |it |the question |me that |me the question )?again|come again|once more|one more time|pardon|what did you say|what was that|i (?:didnt|did not) (?:hear|catch|get) (?:that|it|you|the question))$/,
];
export function asksToHearQuestion(text: string): boolean {
  const w = normalizeWords(text);
  while (w.length > 1 && COURTESY.has(w[0]!)) w.shift();
  while (w.length > 1 && COURTESY.has(w.at(-1)!) && w.at(-1) !== "me") w.pop();
  const t = w.join(" ");
  return REPEAT.some((r) => r.test(t));
}

// ---------------------------------------------------------------------------
// Numbers and amounts

/** Reads one spoken whole number starting at i: "twelve hundred", "two thousand five hundred", "twenty five". */
export function spokenNumber(w: readonly string[], i: number): { value: number; next: number } | null {
  let total = 0;
  let part: number | null = null;
  let k = i;
  let last: "unit" | "ten" | "scale" | null = null;
  for (; k < w.length; k++) {
    const t = w[k]!;
    if (t === "and" && last === "scale" && (Object.hasOwn(UNITS, w[k + 1] ?? "") || Object.hasOwn(TENS, w[k + 1] ?? ""))) continue;
    if (Object.hasOwn(UNITS, t) && t !== "oh") {
      if (last === "unit" || (last === "ten" && UNITS[t]! >= 10)) break;
      part = (part ?? 0) + UNITS[t]!;
      last = "unit";
    } else if (Object.hasOwn(TENS, t)) {
      if (last === "unit" || last === "ten") break;
      part = (part ?? 0) + TENS[t]!;
      last = "ten";
    } else if (t === "hundred" && part !== null) {
      part *= 100;
      last = "scale";
    } else if (t === "thousand" && part !== null) {
      total += part * 1000;
      part = null;
      last = "scale";
    } else break;
  }
  return last === null ? null : { value: total + (part ?? 0), next: k };
}

const unique = <T,>(xs: T[]) => [...new Set(xs)];

/** Digits as written by the transcriber ("$1,234.50", "850", "1.2k" is not read) and spoken numbers. */
export function readAmounts(text: string): number[] {
  const out: { at: number; value: number }[] = [];
  for (const m of text.matchAll(/(?<![\d.,/-])\$?\s?(\d{1,3}(?:,\d{3})+|\d+)(\.\d{1,2})?(?![\d/]|[.,]\d|-\d|\s*(?:st|nd|rd|th)\b|k\b)/gi)) out.push({ at: m.index, value: Number(m[1]!.replaceAll(",", "") + (m[2] ?? "")) });
  const w = wordsWithHyphens(text);
  for (let i = 0; i < w.length; i++) {
    // "one" alone is usually a pronoun ("that one").
    const n = spokenNumber(w, i);
    if (!n) continue;
    if (!(n.next === i + 1 && w[i] === "one")) {
      let value = n.value;
      // "... dollars and fifty cents"
      const rest = w.slice(n.next);
      if (rest[0] === "dollars" || rest[0] === "dollar") {
        const c = spokenNumber(w, n.next + (rest[1] === "and" ? 2 : 1));
        if (c && w[c.next]?.startsWith("cent") && c.value < 100) {
          value += c.value / 100;
          n.next = c.next;
        }
      }
      if (rest[0]?.startsWith("cent")) value = value / 100;
      out.push({ at: text.length + i, value });
    }
    i = n.next - 1;
  }
  return unique(out.map((x) => x.value));
}

/** "nothing" counts as zero only when it is the answer itself, never inside another statement. */
export const readsAsZero = (text: string): boolean => {
  const w = normalizeWords(text);
  return readAmounts(text).length === 0 && (w.includes("zero") || (w.length <= 5 && (w.includes("nothing") || hasPhrase(w, "no money"))));
};

export type Basis = "gross" | "net";
export function readPayBasis(text: string): Basis | "both" | null {
  const w = normalizeWords(text);
  const gross = hasAny(w, ["before tax", "before taxes", "before deductions", "gross", "pretax", "pre tax"]);
  const net = hasAny(w, ["after tax", "after taxes", "after deductions", "take home", "takehome", "net", "bring home"]);
  return gross && net ? "both" : gross ? "gross" : net ? "net" : null;
}

export type Frequency = "weekly" | "biweekly" | "twice_monthly" | "monthly" | "yearly";
/** Distinct readings. "bimonthly" has two meanings and is reported as both. */
export function readFrequencies(text: string): Frequency[] {
  let t = ` ${normalizeWords(text.replace(/[-–—]/g, " ")).join(" ")} `;
  const found: Frequency[] = [];
  const take = (re: RegExp, ...f: Frequency[]) => {
    if (re.test(t)) {
      found.push(...f);
      t = t.replace(new RegExp(re.source, "g"), " ");
    }
  };
  take(/ (?:bimonthly|bi monthly) /, "twice_monthly", "monthly");
  take(/ (?:every (?:other|two|2|second) weeks?|(?:once )?every (?:two|2) weeks|biweekly|bi weekly|every fortnight|fortnightly) /, "biweekly");
  take(/ (?:twice (?:a|per|each) month|twice monthly|two times (?:a|per) month|2 times (?:a|per) month|semi ?monthly|on the (?:first|1st) and (?:the )?(?:fifteenth|15th)) /, "twice_monthly");
  take(/ (?:twice (?:a|per) week|every day|daily|per hour|an hour|hourly|a day) /);
  take(/ (?:weekly|every week|each week|once a week|a week|per week|every (?:friday|monday|tuesday|wednesday|thursday|saturday|sunday)) /, "weekly");
  take(/ (?:monthly|every month|each month|once a month|a month|per month) /, "monthly");
  take(/ (?:yearly|annually|every year|each year|once a year|a year|per year) /, "yearly");
  return unique(found);
}

// ---------------------------------------------------------------------------
// Dates

export interface SpokenDate {
  /** ISO, as far as stated: YYYY-MM-DD, YYYY-MM or YYYY. */
  iso: string | null;
  /** Something was missing or cannot be read for sure. */
  problem: "NO_YEAR" | "SHORT_YEAR" | "NO_DAY" | "IMPOSSIBLE" | null;
}

const pad = (n: number) => String(n).padStart(2, "0");
const realDate = (y: number, m: number, d: number) => {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
};

/** "1988", "nineteen eighty eight", "two thousand sixteen", "twenty sixteen", "nineteen oh five". */
function readYear(w: readonly string[], i: number): { year: number; next: number } | { short: true; next: number } | null {
  const t = w[i];
  if (t === undefined) return null;
  if (/^(1[89]|20|21)\d{2}$/.test(t)) return { year: Number(t), next: i + 1 };
  if (/^\d{2}$/.test(t)) return { short: true, next: i + 1 };
  if (t === "two" && w[i + 1] === "thousand") {
    const k = w[i + 2] === "and" ? i + 3 : i + 2;
    const rest = spokenNumber(w, k);
    return rest && rest.value < 100 ? { year: 2000 + rest.value, next: rest.next } : { year: 2000, next: i + 2 };
  }
  const century = t === "nineteen" ? 1900 : t === "twenty" ? 2000 : t === "eighteen" ? 1800 : null;
  if (century === null) return null;
  if (w[i + 1] === "hundred") return { year: century, next: i + 2 };
  if (w[i + 1] === "oh" && Object.hasOwn(UNITS, w[i + 2] ?? "")) return { year: century + UNITS[w[i + 2]!]!, next: i + 3 };
  const rest = spokenNumber(w, i + 1);
  return rest && rest.value >= 10 && rest.value < 100 ? { year: century + rest.value, next: rest.next } : null;
}

function readDay(w: readonly string[], i: number): { day: number; next: number } | null {
  const t = w[i];
  if (t === undefined) return null;
  const m = /^(\d{1,2})(?:st|nd|rd|th)?$/.exec(t);
  if (m && Number(m[1]) >= 1 && Number(m[1]) <= 31) return { day: Number(m[1]), next: i + 1 };
  if (Object.hasOwn(ORDINALS, t)) return { day: ORDINALS[t]!, next: i + 1 };
  if (Object.hasOwn(TENS, t) && Object.hasOwn(ORDINALS, w[i + 1] ?? "") && ORDINALS[w[i + 1]!]! < 10) return { day: TENS[t]! + ORDINALS[w[i + 1]!]!, next: i + 2 };
  const n = spokenNumber(w, i);
  // "March fourteen nineteen eighty eight": the day is at most one number word pair.
  if (n && n.value >= 1 && n.value <= 31) return { day: n.value, next: n.next };
  return null;
}

const monthOf = (t: string | undefined) => (t === undefined ? null : MONTHS.includes(t) ? MONTHS.indexOf(t) + 1 : (SHORT_MONTHS[t] ?? null));

/** Every distinct date statement, in order. A month without a year is reported as a problem, never completed. */
export function readDates(text: string): SpokenDate[] {
  const out: SpokenDate[] = [];
  const add = (y: number | null, m: number | null, d: number | null, short = false) => {
    if (y === null) return out.push({ iso: null, problem: short ? "SHORT_YEAR" : "NO_YEAR" });
    if (m !== null && (m < 1 || m > 12)) return out.push({ iso: null, problem: "IMPOSSIBLE" });
    if (m !== null && d !== null) return out.push(realDate(y, m, d) ? { iso: `${y}-${pad(m)}-${pad(d)}`, problem: null } : { iso: null, problem: "IMPOSSIBLE" });
    return out.push({ iso: m === null ? String(y) : `${y}-${pad(m)}`, problem: "NO_DAY" });
  };
  let rest = text;
  // 3/14/1988, 3-14-1988, 1988-03-14: US order, as the form prints it.
  rest = rest.replace(/(?<!\d)(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)/g, (_, y, m, d) => (add(Number(y), Number(m), Number(d)), " "));
  rest = rest.replace(/(?<!\d)(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})(?!\d)/g, (_, m, d, y: string) => (add(y.length === 4 ? Number(y) : null, Number(m), Number(d), y.length === 2), " "));
  rest = rest.replace(/(?<!\d)(\d{1,2})\/(\d{4})(?!\d)/g, (_, m, y) => (add(Number(y), Number(m), null), " "));
  const w = wordsWithHyphens(rest);
  const used = new Set<number>();
  for (let i = 0; i < w.length; i++) {
    // "may" is usually the verb unless a day or year follows it.
    const month = monthOf(w[i]);
    if (month === null) continue;
    let k = i + 1;
    let day: number | null = null;
    // "the 14th of March"
    const before = w[i - 1] === "of" ? i - 2 : i - 1;
    let prior = before >= 0 && !used.has(before) && (w[i - 1] === "of" || /^\d{1,2}(st|nd|rd|th)$/.test(w[before]!)) ? (readDay(w, before - 1 >= 0 && Object.hasOwn(TENS, w[before - 1]!) ? before - 1 : before)) : null;
    // "12 July 1997", "twelve July 1997": a plain number right before the month is its day when a year follows the month.
    if (!prior && i > 0 && !used.has(i - 1)) {
      const start = i >= 2 && Object.hasOwn(TENS, w[i - 2]!) && !used.has(i - 2) ? i - 2 : i - 1;
      const d = readDay(w, start);
      const y = readYear(w, w[i + 1] === "of" ? i + 2 : i + 1);
      if (d && d.next === i && y && "year" in y) prior = d;
    }
    if (prior) day = prior.day;
    else {
      if (w[k] === "the") k++;
      const year = readYear(w, k);
      const d = year && "year" in year ? null : readDay(w, k);
      if (d) {
        day = d.day;
        k = d.next;
      }
    }
    if (w[k] === "of" || w[k] === "in") k++;
    const y = readYear(w, k);
    if (w[i] === "may" && day === null && !y) continue;
    for (let u = i; u < (y?.next ?? k); u++) used.add(u);
    if (!y) add(null, month, day);
    else if ("short" in y) add(null, month, day, true);
    else add(y.year, month, day);
    i = (y?.next ?? k) - 1;
  }
  if (out.length === 0) {
    // A bare year ("in 2006").
    for (let i = 0; i < w.length; i++) {
      const y = readYear(w, i);
      if (y && "year" in y) {
        add(y.year, null, null);
        i = y.next - 1;
      }
    }
  }
  return out.filter((d, i) => out.findIndex((x) => x.iso === d.iso && x.problem === d.problem) === i);
}

/**
 * A date said in pieces over several turns ("August" ... "2027" ... "twelve"): the month by name, a
 * four-digit year and a day, each said once. A bare number counts as the day only in a short reply or
 * right next to the month, and never when the month is not named (it could be the month). `iso` only
 * when all three are known, consistent and the date exists. Different values for one part: `several`.
 */
export function readDateParts(texts: readonly string[]): { month: number | null; day: number | null; year: number | null; iso: string | null; several: boolean } {
  const months = new Set<number>(), days = new Set<number>(), years = new Set<number>();
  for (const text of texts) {
    const w = wordsWithHyphens(text.replace(/[,.]/g, " "));
    const used = new Set<number>();
    for (let i = 0; i < w.length; i++) {
      const y = readYear(w, i);
      if (y && "year" in y) { years.add(y.year); for (let u = i; u < y.next; u++) used.add(u); i = y.next - 1; }
    }
    const at = w.findIndex((t, i) => !used.has(i) && monthOf(t) !== null && (t !== "may" || w.length <= 3));
    if (at >= 0) { months.add(monthOf(w[at])!); used.add(at); }
    for (let i = 0; i < w.length; i++) {
      if (used.has(i)) continue;
      const d = readDay(w, i);
      if (!d) continue;
      const near = at >= 0 && (d.next === at || i === at + 1 || (w[at + 1] === "the" && i === at + 2));
      if (near || w.length - used.size <= 3) days.add(d.day);
      i = d.next - 1;
    }
  }
  const one = (x: Set<number>) => (x.size === 1 ? [...x][0]! : null);
  const month = one(months), day = one(days), year = one(years);
  const iso = month !== null && day !== null && year !== null && realDate(year, month, day) ? `${year}-${pad(month)}-${pad(day)}` : null;
  return { month, day, year, iso, several: months.size > 1 || days.size > 1 || years.size > 1 };
}

// ---------------------------------------------------------------------------
// Digit strings, email

/** All digits in speaking order: "six one four, 555, 0 1 0 0" -> "6145550100". "double five" is read as 55. */
export function readDigits(text: string): string {
  const w = wordsWithHyphens(text.replace(/[().]/g, " "));
  let out = "";
  for (let i = 0; i < w.length; i++) {
    const t = w[i]!;
    const times = t === "double" ? 2 : t === "triple" ? 3 : 1;
    const x = times > 1 ? w[++i] : t;
    if (x === undefined) break;
    if (/^\d+$/.test(x)) out += x.repeat(times);
    else if (Object.hasOwn(UNITS, x) && UNITS[x]! < 10) out += String(UNITS[x]).repeat(times);
    else if (x === "o") out += "0".repeat(times);
  }
  return out;
}

/** Digits the way people say phone numbers: "six fourteen, five fifty-five, oh one hundred" -> 614 555 0100. */
export function readPhoneDigits(text: string): string {
  const w = wordsWithHyphens(text.replace(/[().]/g, " "));
  const out: string[] = [];
  for (let i = 0; i < w.length; i++) {
    const t = w[i]!;
    const unit = (x: string | undefined) => (x !== undefined && Object.hasOwn(UNITS, x) && x !== "oh" && UNITS[x]! > 0 && UNITS[x]! < 10 ? UNITS[x]! : null);
    if (unit(t) !== null && w[i + 1] === "hundred") {
      out.push(`${unit(t)}00`);
      i++;
    } else if (Object.hasOwn(TENS, t)) {
      const u = unit(w[i + 1]);
      out.push(String(TENS[t]! + (u ?? 0)));
      if (u !== null) i++;
    } else if (Object.hasOwn(UNITS, t) && UNITS[t]! >= 10) out.push(String(UNITS[t]));
    else out.push(t);
  }
  return readDigits(out.join(" "));
}

/**
 * Every address the words can mean, written ("a.b@example.org") or spoken in
 * pieces: "s one smith at example dot org", "S-M-I-T-H at example.org", "smith
 * at the rate example dot com". Several readings when the words allow several
 * ("one" can be "1" or the word); the grounding takes an address only if the
 * model heard one of them. Words in front ("my email is") are not part of it.
 */
export function readEmails(raw: string): string[] {
  // "Priya @gmail.com": the transcriber writes the sign, sometimes with spaces around it.
  const text = raw.replace(/\s*@\s*/g, "@");
  const written = [...text.matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g)].map((m) => m[0].toLowerCase().replace(/\.$/, ""));
  if (written.length) return unique(written);
  const t = text.toLowerCase()
    .replace(/@/g, " at ")
    .replace(/\bat the rate(?: of)?\b|\bat (?:sign|symbol)\b/g, " at ")
    .replace(/[,;!?"“”]/g, " ")
    // A dot inside a word is part of it ("gmail.com", "j.smith"); at the end it ends the sentence.
    .replace(/\.(?=\s|$)/g, " ");
  const tokens = t.split(/\s+/).filter(Boolean);
  // The last "at" that is followed by a domain: "I'm at home" has none.
  for (let at = tokens.length - 1; at > 0; at--) {
    if (tokens[at] !== "at") continue;
    const domain = readDomain(tokens.slice(at + 1));
    if (!domain) continue;
    let local = tokens.slice(0, at);
    // "My email address is", "it's", "sure, it's": words in front of the address.
    while (local.length > 0 && EMAIL_LEAD.has(local[0]!.replace(/[’']/g, ""))) local = local.slice(1);
    if (local.length === 0 || local.length > MAX_EMAIL_PIECES) return [];
    return unique(localReadings(local).filter((l) => /^[a-z0-9][a-z0-9._%+-]*$/.test(l) && !/\.\.|\.$/.test(l)).map((l) => `${l}@${domain}`));
  }
  return [];
}

const EMAIL_LEAD = new Set(["my", "email", "e-mail", "mail", "address", "is", "its", "it", "thats", "that", "sure", "yes", "yeah", "okay", "ok", "so", "um", "uh", "well", "the", "and"]);
/** More words than this before "at" is a sentence, not an address. */
const MAX_EMAIL_PIECES = 16;
const SEPARATORS: Record<string, string> = { dot: ".", period: ".", point: ".", underscore: "_", dash: "-", hyphen: "-" };

/** "example dot org", "example.org", "g mail dot com". Null: no domain with a dot. */
function readDomain(tokens: readonly string[]): string | null {
  let out = "", dots = 0;
  for (let i = 0; i < tokens.length; i++) {
    const w = tokens[i]!;
    if (w === "dot") {
      const next = tokens[i + 1];
      if (!next || !/^[a-z0-9-]+(?:\.[a-z0-9-]+)*$/.test(next)) return null;
      out += `.${next}`;
      dots++;
      i++;
      continue;
    }
    if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)*$/.test(w)) break;
    // A word after the domain was complete ("... dot com please") ends it.
    if (dots > 0 || (out.includes(".") && !w.includes("."))) break;
    out += w;
    if (w.includes(".")) dots++;
  }
  return dots > 0 && /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(out) ? out : null;
}

/** The part before "at", piece by piece. Number words give two readings: digits and the words themselves. */
function localReadings(pieces: readonly string[]): string[] {
  const asDigits: string[] = [], asWords: string[] = [];
  for (let i = 0; i < pieces.length; i++) {
    const w = pieces[i]!;
    const times = w === "double" ? 2 : w === "triple" ? 3 : 1;
    const x = times > 1 ? pieces[++i] : w;
    if (x === undefined) return [];
    if (Object.hasOwn(SEPARATORS, x)) {
      asDigits.push(SEPARATORS[x]!);
      asWords.push(SEPARATORS[x]!);
      continue;
    }
    // "J-O-H-N" is spelled; "mary-jane" keeps its dash.
    const parts = x.split("-");
    const piece = parts.length > 1 && parts.every((p) => p.length === 1) ? parts.join("") : x;
    const digit = Object.hasOwn(UNITS, piece) && UNITS[piece]! < 10 && piece !== "oh" ? String(UNITS[piece]) : piece;
    asDigits.push(digit.repeat(times));
    asWords.push(piece.repeat(times));
  }
  return unique([asDigits.join(""), asWords.join("")]);
}

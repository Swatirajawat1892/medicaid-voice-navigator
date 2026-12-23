import { US_STATES } from "../form-engine/value-normalizer";
import { normalizeWords } from "../harness/confirmation-evidence";
import { wantsChange } from "./intent";
import { type AnswerKind, kindOf, soundedLike, withoutAmounts } from "./plausible";
import { readPhoneDigits, spokenNumber } from "./speech";
import type { PartDef, Reading } from "./structured";

/** The parts of an address. Apartment and county are never asked for on their own; the read-back says when they are missing. */
export const ADDRESS_PARTS: readonly PartDef[] = [
  { key: "line1", name: "the street address", ask: "What is the street address, starting with the house number?", required: true, words: ["street", "street address", "street name", "house number", "street number", "road"] },
  { key: "unit", name: "the apartment number", ask: "What is the apartment or unit number?", required: false, words: ["apartment", "apartment number", "unit", "unit number", "suite", "apt"] },
  { key: "city", name: "the city", ask: "Which city is that in?", required: true, words: ["city", "town"] },
  { key: "state", name: "the state", ask: "Which state is that in?", required: true, words: ["state"] },
  { key: "zip", name: "the ZIP code", ask: "What is the five-digit ZIP code? You can say it one digit at a time.", required: true, words: ["zip", "zip code", "zipcode", "postal code"] },
  { key: "county", name: "the county", ask: "Which county is that in?", required: false, words: ["county"] },
];

const TYPES = "street|st|avenue|ave|av|road|rd|drive|dr|lane|ln|boulevard|blvd|court|ct|place|pl|highway|hwy|parkway|pkwy|circle|cir|terrace|ter|way|trail|square|loop|alley|pike|row|run|path|crossing|plaza";
const SIDES = "north|south|east|west|northeast|northwest|southeast|southwest|n|s|e|w|ne|nw|se|sw";
const NUMBERISH = new Set("zero oh o one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand double triple".split(" "));
const isNumberWord = (w: string) => /^\d+$/.test(w) || NUMBERISH.has(w);
/** Words of a correction or a sentence around a part, never part of a place name. */
const AROUND = new Set("um uh so well yes yeah no nope not okay ok sorry actually i mean meant its it is the thats that this a an at in on my our his her their live lives living and comma address home mailing street city town of state zip code called should be please wait was".split(" "));
const STATES = Object.entries(US_STATES).sort((a, b) => b[1].length - a[1].length);
const title = (s: string) => s.replace(/(^|[\s'-])(\p{Ll})/gu, (_, a: string, b: string) => a + b.toUpperCase());

/** Small words inside a place name: "King of Prussia", "Truth or Consequences". */
const INSIDE = new Set("of or the and in on a de la".split(" "));
/** Kinds of answers that are no part of an address, whichever was asked for. */
const NO_PART: ReadonlySet<AnswerKind> = new Set<AnswerKind>(["amount", "frequency", "date", "phone", "email", "duration", "verdict"]);
/** "Neal" in "Neal Street": the name of a street, never a city. */
export const partOfStreet = (said: string, name: string): boolean => new RegExp(`\\b${name.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s+(?:${TYPES})\\b`, "i").test(said);
export const NAMES_A_PART = /\b(?:address|street|road|city|town|state|zip|zipcode|county|apartment|apt|unit|suite|house)\b/i;
/** "Change it to Dublin": the part that was asked for. */
const CHANGE_IT_TO = /\b(?:change|correct|fix|update) (?:it|that|this) to\b/i;
/** What the whole reply is instead of an address. "Change my pay" is a request; "change the ZIP code" is about a part. */
export function otherThanAddress(said: string): AnswerKind | null {
  const kind = kindOf(said);
  if (kind && NO_PART.has(kind)) return kind;
  return wantsChange(said) && !NAMES_A_PART.test(said) && !CHANGE_IT_TO.test(said) && !/\d{4}/.test(withoutAmounts(said)) && kind !== "address" ? "request" : null;
}

/** "four three oh oh four", "43 004", "forty-three thousand four" -> digits. */
function digitsOf(words: readonly string[]): string {
  if (words.includes("thousand")) {
    const n = spokenNumber(words, 0);
    if (n && n.next === words.length) return String(n.value);
  }
  return readPhoneDigits(words.join(" "));
}
/** A house number: "one hundred", "one oh one", "12 34" -> as one number. */
function houseNumber(words: readonly string[]): string {
  const n = words.some((w) => w === "hundred" || w === "thousand") ? spokenNumber(words, 0) : null;
  return n && n.next === words.length ? String(n.value) : readPhoneDigits(words.join(" "));
}

interface Word { w: string; raw: string; /** A comma or full stop follows. */ stop: boolean }
function split(text: string): Word[] {
  const out: Word[] = [];
  for (const m of text.replace(/[-–—/]/g, " ").replace(/#\s*/g, " number ").matchAll(/([\p{L}\p{N}'’]+)([^\p{L}\p{N}'’]*)/gu)) out.push({ raw: m[1]!, w: normalizeWords(m[1]!).join("") , stop: /[,.;]/.test(m[2]!) });
  return out;
}

/** Single letters in a row spell a word: "C-O-L-U-M-B-U-S". */
function unspell(words: Word[]): Word[] {
  const out: Word[] = [];
  for (let i = 0; i < words.length; i++) {
    let j = i;
    while (j < words.length && /^\p{L}$/u.test(words[j]!.w)) j++;
    if (j - i >= 3) {
      const s = words.slice(i, j).map((x) => x.w).join("");
      out.push({ raw: title(s), w: s, stop: words[j - 1]!.stop });
      i = j - 1;
    } else out.push(words[i]!);
  }
  return out;
}

/** An apartment: "2B", "two B", "B 12", "twelve". */
function unitAt(words: readonly Word[], i: number): { value: string; next: number } | null {
  let k = i;
  let value = "";
  while (k < words.length && value.length < 6) {
    const w = words[k]!;
    if (/^\d{1,5}$/.test(w.w) && !/\d{5}/.test(w.w)) value += w.w;
    else if (/^\d{1,4}\p{L}$|^\p{L}\d{1,4}$/u.test(w.w)) value += w.w.toUpperCase();
    else if (NUMBERISH.has(w.w) && w.w !== "o") {
      let e = k;
      while (e < words.length && NUMBERISH.has(words[e]!.w) && !(e > k && words[e - 1]!.stop)) e++;
      value += houseNumber(words.slice(k, e).map((x) => x.w));
      k = e - 1;
    } else if (/^\p{L}$/u.test(w.w)) value += w.w.toUpperCase();
    else break;
    k++;
    if (words[k - 1]!.stop) break;
  }
  return value && value.length <= 8 ? { value, next: k } : null;
}

/**
 * Reads the parts out of what was said. `asking`: the part that was asked
 * for, so that "43004" or "Columbus" alone has a meaning. It reports only what
 * is there: nothing is completed, guessed or looked up.
 */
export function readAddress(said: string, asking: string | null): Reading {
  const other = otherThanAddress(said);
  if (other) {
    const like = soundedLike(other), def = ADDRESS_PARTS.find((d) => d.key === asking);
    return like && def ? { [def.key]: { problem: `${like}, not ${def.name}.` } } : {};
  }
  const r: Reading = {};
  const request = wantsChange(said);
  // "It's Dublin, not Columbus": what it is not is no part of the address.
  const text = withoutAmounts(said).replace(/,?\s*\bnot\s+(?!(?:an?\s+|any\s+)?(?:apartment|apt|unit|suite)\b)[^,.;]*/gi, (m) => (m.startsWith(",") ? "" : " "));
  const words = unspell(split(text));
  const used = new Set<number>();
  const take = (a: number, b: number) => { for (let i = a; i < b; i++) used.add(i); };
  const w = words.map((x) => x.w);

  // Apartment first: its number must not be taken for anything else.
  const none = /\b(?:no|without|not|isn['’]?t|don['’]?t have)\b[^,.]*\b(?:apartment|apt|unit|suite)\b/i.exec(text) !== null;
  if (none) r.unit = { value: null };
  for (let i = 0; i < w.length; i++) {
    if (!["apartment", "apt", "unit", "suite"].includes(w[i]!) || r.unit) continue;
    let k = i + 1;
    while (["number", "is", "its"].includes(w[k] ?? "")) k++;
    const u = unitAt(words, k);
    if (u) {
      r.unit = { value: u.value };
      take(i, u.next);
    }
  }

  // County: "Franklin County", "the county is Franklin".
  const c = w.indexOf("county");
  if (c >= 0) {
    let a = c;
    while (a > 0 && a > c - 3 && !AROUND.has(w[a - 1]!) && !words[a - 1]!.stop && !isNumberWord(w[a - 1]!)) a--;
    const after = w[c + 1] === "is" ? words.slice(c + 2).filter((x) => !AROUND.has(x.w)).slice(0, 2) : [];
    const name = a < c ? words.slice(a, c) : after;
    if (name.length) r.county = { value: title(name.map((x) => x.raw).join(" ")) };
    take(a, a < c ? c + 1 : c + 2 + after.length);
  }

  // Runs of numbers: the first one with words after it is the house number; five digits elsewhere are the ZIP code.
  const runs: { a: number; b: number }[] = [];
  // "OH" in front of a ZIP code is the state, "oh" between digits a zero.
  const ohio = (i: number) => words[i]!.raw === "OH" && /^(?:\d{5})?$/.test(w[i + 1] ?? "");
  for (let i = 0; i < w.length; i++) {
    if (used.has(i) || ohio(i) || !isNumberWord(w[i]!) || (w[i] === "o" && !isNumberWord(w[i + 1] ?? ""))) continue;
    let j = i;
    while (j < w.length && !used.has(j) && !ohio(j) && isNumberWord(w[j]!)) j++;

    runs.push({ a: i, b: j });
    i = j - 1;
  }
  const labelled = w.findIndex((x) => x === "zip" || x === "zipcode");

  // Street: a house number, then words up to the street type, or up to a comma.
  const typeRe = new RegExp(`^(?:${TYPES})$`);
  const sideRe = new RegExp(`^(?:${SIDES})$`);
  // Without "Street" or the like, only a place next to it makes "100 Broadway" an address. "Three children" is none.
  const place = /\d{5}/.test(text) || STATES.some(([, n]) => ` ${w.join(" ")} `.includes(` ${n.toLowerCase()} `));
  for (const run of runs) {
    if (run.b >= w.length || (labelled >= 0 && run.a > labelled)) continue;
    let end = -1;
    for (let k = run.b; k < w.length && k < run.b + 7 && !used.has(k) && (k === run.b || !isNumberWord(w[k]!)); k++) {
      if (typeRe.test(w[k]!) && k > run.b) end = k + 1;
      else if ((asking === "line1" || (asking === null && place)) && words[k]!.stop && end < 0 && k >= run.b && !STATES.some(([, n]) => n.toLowerCase() === w[k])) end = k + 1;
      if (end > 0) break;
    }
    if (end < 0 && asking === "line1") {
      end = run.b;
      while (end < w.length && !used.has(end) && !isNumberWord(w[end]!)) end++;
    }
    if (end <= run.b) continue;
    if (end < w.length && sideRe.test(w[end]!) && words[end - 1]!.stop === false && !used.has(end)) end++;
    const number = houseNumber(w.slice(run.a, run.b));
    const street = title(words.slice(run.b, end).map((x) => x.raw).join(" "));
    r.line1 = { value: `${number} ${street}` };
    take(run.a, end);
    break;
  }

  // "Neal Street" without a house number: a street, never a city. Reported apart (not a part of its own), so that
  // the number said next can complete it. "101" alone, when the street address was asked for: its house number.
  if (!r.line1) {
    for (let k = 1; k < w.length; k++) {
      if (used.has(k) || !typeRe.test(w[k]!)) continue;
      let a = k;
      while (a > 0 && a > k - 3 && !used.has(a - 1) && !isNumberWord(w[a - 1]!) && !AROUND.has(w[a - 1]!) && !words[a - 1]!.stop) a--;
      if (a === k) continue;
      r.street = { value: title(words.slice(a, k + 1).map((x) => x.raw).join(" ")) };
      take(a, k + 1);
      break;
    }
    const free = runs.filter((x) => !used.has(x.a));
    if (asking === "line1" && free.length === 1 && w.every((x, i) => (i >= free[0]!.a && i < free[0]!.b) || used.has(i) || AROUND.has(x))) {
      r.house = { value: houseNumber(w.slice(free[0]!.a, free[0]!.b)) };
      take(free[0]!.a, free[0]!.b);
    }
  }

  // State: a full name, or its two capital letters in front of a number or at the end.
  // "OK." alone agrees; "Tulsa, OK" and "OK 74103" are in Oklahoma.
  const agrees = (i: number) => words[i]!.raw === "OK" && !isNumberWord(w[i + 1] ?? "") && w.every((x, k) => k >= i || AROUND.has(x));
  const codeAt = words.findIndex((x, i) => !used.has(i) && !agrees(i) && /^[A-Z]{2}$/.test(x.raw) && Object.hasOwn(US_STATES, x.raw) && (asking === "state" || i === words.length - 1 || isNumberWord(w[i + 1]!) || used.has(i + 1)));
  let stateAt: { a: number; b: number } | null = codeAt >= 0 ? { a: codeAt, b: codeAt + 1 } : null;
  let state = codeAt >= 0 ? words[codeAt]!.raw : null;
  if (!state) for (const [code, name] of STATES) {
    const p = normalizeWords(name);
    // The last one: "Ohio Avenue, Columbus, Ohio".
    for (let i = w.length - p.length; i >= 0; i--) if (!used.has(i) && p.every((x, k) => w[i + k] === x) && (!stateAt || i > stateAt.a)) {
      stateAt = { a: i, b: i + p.length };
      state = code;
      break;
    }
  }
  // "Washington" alone answers "which city?" as a city.
  if (state && stateAt && !(asking === "city" && stateAt.a === 0 && stateAt.b === w.length)) {
    r.state = { value: state };
    take(stateAt.a, stateAt.b);
  } else stateAt = null;

  // ZIP code.
  const free = runs.filter((x) => !used.has(x.a));
  const zipRuns = labelled >= 0 ? free.filter((x) => x.a > labelled || (free.length === 1)) : asking === "zip" ? free : free.filter((x) => (stateAt ? x.a >= stateAt.b : r.line1 !== undefined || digitsOf(w.slice(x.a, x.b)).length === 5));
  if (zipRuns.length) {
    const groups = zipRuns.map((x) => digitsOf(w.slice(x.a, x.b)));
    const corrected = /\b(?:no|sorry|actually|i mean|wait|not)\b/i.test(text);
    // "43 004" belongs together; "43004, no, 43005" does not.
    const whole = groups.filter((g) => g.length === 5 || g.length === 9);
    const digits = whole.length > 0 ? (whole.length === 1 || corrected ? whole.at(-1)! : "") : groups.join("");
    if (whole.length > 1 && !corrected && new Set(whole).size > 1) r.zip = { problem: "I heard two different ZIP codes." };
    else if (digits.length === 5 || digits.length === 9) r.zip = { value: digits.length === 9 ? `${digits.slice(0, 5)}-${digits.slice(5)}` : digits };
    else if (digits.length > 0) r.zip = { problem: `I heard ${digits.length === 1 ? "only one digit" : digits.length < 5 ? `only ${["", "", "two", "three", "four"][digits.length]} digits` : "too many digits"} for the ZIP code.` };
    zipRuns.forEach((x) => take(x.a, x.b));
  }

  // City: what is left between the street and the state, or the whole answer to "which city?".
  const line = r.line1 ? Math.max(...[...used].filter((i) => i < (stateAt?.a ?? w.length) ), -1) : -1;
  const cityWord = w.findIndex((x, i) => (x === "city" || x === "town") && ["is", "should"].includes(w[i + 1] ?? ""));
  let range: number[] = [];
  if (cityWord >= 0) range = w.map((_, i) => i).filter((i) => i > cityWord + 1 && i < (stateAt?.a ?? w.length));
  else if (stateAt && (r.line1 || asking === "city" || asking === null)) range = w.map((_, i) => i).filter((i) => i > (r.line1 ? lastBefore(used, stateAt!.a) : -1) && i < stateAt!.a);
  else if (asking === "city") range = w.map((_, i) => i);
  else if (r.line1 && !stateAt) range = w.map((_, i) => i).filter((i) => i > line);
  if (request && cityWord < 0) {
    // "Change the city to Dublin": what comes after "to". "Change my pay at Sample Bakery" names no city.
    const to = w.lastIndexOf("to");
    if (w.includes("city") || w.includes("town") || (asking === "city" && CHANGE_IT_TO.test(said))) range = w.map((_, i) => i).filter((i) => i > to && i < (stateAt?.a ?? w.length));
    else if (!r.line1 && !stateAt) range = [];
  }
  const city = range.filter((i) => !used.has(i) && !AROUND.has(w[i]!) && !isNumberWord(w[i]!));
  if (city.length > 0 && city.length <= 4 && city.every((i, n) => n === 0 || i === city[n - 1]! + 1 || w.slice(city[n - 1]! + 1, i).every((x) => AROUND.has(x)))) {
    // "not Cleveland, Columbus": the last piece counts.
    const pieces: number[][] = [[]];
    for (const i of city) { pieces.at(-1)!.push(i); if (words[i]!.stop) pieces.push([]); }
    const last = pieces.filter((p) => p.length).at(-1)!;
    const name = words.slice(last[0]!, last.at(-1)! + 1).map((x, n) => ({ ...x, keep: last.includes(last[0]! + n), small: INSIDE.has(x.w) })).filter((x) => x.keep || x.small);
    r.city = { value: name.map((x) => (x.small ? x.raw.toLowerCase() : title(x.raw))).join(" ") };
  }

  // Short answers to one question.
  if (asking === "unit" && !r.unit) {
    const u = unitAt(words.filter((x) => !AROUND.has(x.w) && x.w !== "number"), 0);
    r.unit = u ? { value: u.value } : /\b(?:no|none|nope)\b/i.test(text) ? { value: null } : { problem: "I didn't get the apartment number." };
  }
  if (asking === "county" && !r.county) {
    const name = words.filter((x) => !AROUND.has(x.w) && !isNumberWord(x.w));
    if (name.length > 0 && name.length <= 3) r.county = { value: title(name.map((x) => x.raw).join(" ")) };
  }
  return r;
}
const lastBefore = (used: ReadonlySet<number>, at: number) => Math.max(-1, ...[...used].filter((i) => i < at));

/** The stored form shown on screen, back into parts: "100 Sample Street, 2B, Columbus, OH 43004, Franklin County". */
export function partsFromDisplay(display: string): Record<string, string | null> {
  const p = display.split(",").map((x) => x.trim());
  const at = p.findIndex((x, i) => i > 0 && /^[A-Z]{2} \d{5}(?:-\d{4})?$/.test(x));
  if (at < 2) return {};
  const [state, zip] = p[at]!.split(" ");
  return { line1: p[0]!, unit: at > 2 ? p.slice(1, at - 1).join(", ") : null, city: p[at - 1]!, state: state!, zip: zip!, county: p[at + 1]?.replace(/ County$/i, "") ?? null };
}

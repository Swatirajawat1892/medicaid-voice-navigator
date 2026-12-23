import type { FieldView, PersonView } from "../application/view";
import { US_STATES } from "../form-engine/value-normalizer";
import { evaluateProposalSupport, normalizeWords, type UtteranceTurn } from "../harness/confirmation-evidence";
import { resolveNameEvidence, sameName } from "../harness/name-evidence";
import { valueTokenMinProb } from "../transcript/quality";
import { partOfStreet, readAddress } from "./address";
import { type AnswerKind, kindOf, soundedLike, withoutHowOften } from "./plausible";
import { hasPhrase, type Polarity, readAmounts, readDateParts, readDates, readDigits, readEmails, readFrequencies, readPayBasis, readPhoneDigits, readPlainYesNo, readPostpone, readsAsZero, readYesNo } from "./speech";

/**
 * Grounding: is the value the model wants to record what the user actually
 * said? One policy per answer type. The model only suggests a reading; every
 * policy derives its own reading from the accepted transcript and refuses
 * anything the two do not agree on. A grounded value is still only a proposal.
 */
export type GroundingCode =
  | "NO_REPLY" | "TRANSCRIPT_UNCERTAIN" | "NOT_WHAT_WAS_SAID" | "WRONG_KIND" | "WRONG_PERSON" | "SPELLING_UNCERTAIN" | "ANSWER_YES_OR_NO" | "NOT_ASKED_YET" | "CHOICE_UNCLEAR" | "SEVERAL_READINGS"
  | "DATE_INCOMPLETE" | "DATE_IMPOSSIBLE" | "BASIS_MISSING" | "NET_PAY" | "FREQUENCY_AMBIGUOUS" | "PERSON_UNCLEAR" | "PART_MISSING" | "USER_POSTPONED" | "NEEDS_SCREEN" | "INVALID_VALUE";

export type Grounding =
  /** `raw` goes to the form engine, which normalizes and validates it. */
  | { ok: true; raw: unknown }
  /** `ask`: what to ask the user. Fixed text, plus names or options already on the form. */
  | { ok: false; code: GroundingCode; ask: string; /** An amount that was clear while something else was not. */ amount?: number; /** Said to the user before the question is asked again. */ lead?: string; /** Said instead of the question: exactly what is missing ("Which day in August 2027?"). */ question?: string };

export interface GroundingInput {
  field: FieldView;
  /** What the model proposes, as received from the tool call. */
  value: unknown;
  /** Accepted user turns that can answer this question, oldest first. */
  turns: readonly UtteranceTurn[];
  /** All accepted turns, for names (a spelling can continue in the next turn). */
  allTurns: readonly UtteranceTurn[];
  /** The assistant asked exactly this question before the last turn. */
  asked: boolean;
  /** An amount from an earlier turn that only lacked its basis, and whether the basis was just asked. */
  amount: number | null;
  basisAsked: boolean;
  /** The user asked to change this very answer: "change my employer to Green Garden" has the new one in it. */
  correcting?: boolean;
  people: readonly PersonView[];
  speakerIsPrimary: boolean;
  /** Spoken alternatives for choices: option value -> phrases. */
  phrases: Readonly<Record<string, readonly string[]>>;
}

const MIN_VALUE_TOKEN_PROB = 0.2;
const no = (code: GroundingCode, ask: string, extra: { amount?: number; lead?: string; question?: string } = {}): Grounding => ({ ok: false, code, ask, ...extra });
const yes = (raw: unknown): Grounding => ({ ok: true, raw });
const text = (t: readonly UtteranceTurn[]) => t.map((x) => x.transcript ?? "").join(" ").trim();
const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));

/** Data types with a tested policy. Anything else is completed on screen. */
export const VOICE_TYPES: ReadonlySet<FieldView["dataType"]> = new Set(["person_name", "boolean", "enum", "multi_select", "date", "integer", "money", "record_refs", "text", "phone", "email", "address"]);

export type VoiceSupport = "voice" | "screen";
export const voiceSupport = (f: FieldView): VoiceSupport => (VOICE_TYPES.has(f.dataType) && !["manual", "external", "unsupported"].includes(f.state) ? "voice" : "screen");

/**
 * The model's value in the form the policies compare: "$900 before taxes" is
 * the amount 900. Only its notation changes; what was said is checked after.
 */
function inPolicyForm(f: FieldView, value: unknown): unknown {
  const inner = value !== null && typeof value === "object" && !Array.isArray(value) && "amount" in value ? (value as { amount: unknown }).amount : value;
  if (typeof inner !== "string") return value;
  if (f.dataType === "money" || f.dataType === "integer") {
    const n = readAmounts(inner);
    return n.length === 1 ? String(n[0]) : value;
  }
  if (f.dataType === "date") {
    // "2006-03" is already as exact as it can be; read as words it would become the year alone.
    if (/^\d{4}-\d{2}(?:-\d{2})?$/.test(inner.trim())) return inner.trim();
    const d = readDates(inner);
    return d.length === 1 && d[0]!.iso !== null ? d[0]!.iso : value;
  }
  if (f.dataType === "boolean") {
    const p = readYesNo(inner);
    return p === "unclear" ? value : p;
  }
  return value;
}

/** Kinds of answers that a question of this type can never mean. Addresses check their parts themselves; choices have their own words. */
const NEVER: Partial<Record<FieldView["dataType"], readonly AnswerKind[]>> = {
  person_name: ["amount", "frequency", "date", "phone", "email", "zip", "address", "duration", "verdict", "request"],
  text: ["amount", "frequency", "date", "phone", "email", "zip", "verdict", "request"],
  date: ["amount", "phone", "email", "zip", "address"],
  integer: ["amount", "frequency", "date", "phone", "email", "zip", "address", "duration"],
  money: ["frequency", "date", "phone", "email", "zip", "address", "duration"],
};
/** Some free-text questions ask for exactly these. */
const ASKED: Partial<Record<AnswerKind, RegExp>> = { frequency: /\bhow often\b/i, date: /\b(?:when|date|until|expires?)\b/i, duration: /\bhow (?:long|old|many)\b/i, phone: /\b(?:phone|contact)\b/i, email: /\b(?:email|contact)\b/i };
/** The whole reply is clearly another kind of answer than the one asked for. */
export function wrongKind(f: FieldView, said: string): AnswerKind | null {
  const never = NEVER[f.dataType], kind = never ? kindOf(said) : null;
  return kind && never!.includes(kind) && !ASKED[kind]?.test(f.question) ? kind : null;
}
/** No question of the form counts more than this. A year or a ZIP code is no number of children. */
const MAX_COUNT = 999;

export function ground(given: GroundingInput): Grounding {
  const i = { ...given, value: inPolicyForm(given.field, given.value) };
  if (voiceSupport(i.field) !== "voice") return no("NEEDS_SCREEN", "This one can't be answered by voice. Say that it is filled in on screen or by hand.");
  const last = i.turns.at(-1);
  if (!last) return no("NO_REPLY", "Ask the question and wait for the answer.");
  if (i.turns.some((t) => t.status !== "completed" || t.transcript === null)) return no("TRANSCRIPT_UNCERTAIN", "Say you did not catch that and ask again.");
  if (last.quality?.unexpectedScripts.length || last.quality?.empty) return no("TRANSCRIPT_UNCERTAIN", "Say you did not catch that and ask again.");
  const latest = last.transcript!;
  // Names and free text are checked word by word below. Elsewhere one doubtful word can change the whole answer.
  if (last.quality?.uncertain && !["person_name", "text"].includes(i.field.dataType) && doubtfulWords(last)) return no("TRANSCRIPT_UNCERTAIN", "Say you did not catch that clearly and ask again.");
  const postponed = readPostpone(latest);
  if ((postponed.later || (postponed.blank && i.field.dataType !== "multi_select")) && i.field.dataType !== "money") return no("USER_POSTPONED", "The user does not know or does not want to answer. Use defer_question.");

  const kind = wrongKind(i.field, latest);
  if (kind && !(kind === "request" && i.correcting)) { const lead = soundedLike(kind); return no("WRONG_KIND", "The user said something else than an answer to this question. Ask the question again.", lead ? { lead: `${lead}.` } : {}); }

  switch (i.field.dataType) {
    case "person_name": return groundName(i);
    case "boolean": return groundBoolean(i, latest);
    case "enum": return i.field.choices.some((c) => c.value === "twice_monthly") ? groundFrequency(i, latest) : groundChoices(i, latest, false);
    case "multi_select": return groundChoices(i, latest, true);
    case "date": return groundDate(i, latest);
    case "integer": return groundInteger(i, latest);
    case "money": return groundMoney(i, latest);
    case "record_refs": return groundPeople(i, latest);
    case "text": return groundText(i);
    case "phone": return groundPhone(i);
    case "email": return groundEmail(i);
    case "address": return groundAddress(i);
    default: return no("NEEDS_SCREEN", "This one can't be answered by voice. Say that it is filled in on screen.");
  }
}

/** The words that spell `value` were transcribed with confidence. Unknown confidence passes: the read-back still follows. */
const confident = (turns: readonly UtteranceTurn[], value: string) => turns.every((t) => (valueTokenMinProb(t.logprobs, value) ?? 1) >= MIN_VALUE_TOKEN_PROB);

/** Words that carry no answer: whether these were heard well does not matter. */
const NO_ANSWER = new Set("a an the um uh well so hi hello there please okay ok its it is thats that this was i im my me we our he shes hes she her his they their them born on in at and of number phone address date birthday zip code think".split(" "));
/** A word that can be part of the answer was transcribed with little confidence. Without word-level data the doubt stands. */
function doubtfulWords(t: UtteranceTurn): boolean {
  if (!t.logprobs?.length || t.logprobs.some((l) => typeof l.token !== "string")) return true;
  const words: { text: string; p: number }[] = [];
  for (const { token, logprob } of t.logprobs as { token: string; logprob: number }[]) {
    // A token that starts with a space starts a new word; the others continue it.
    if (words.length === 0 || /^\s/.test(token)) words.push({ text: "", p: 1 });
    const w = words.at(-1)!;
    w.text += token;
    // A doubtful comma is not a doubtful word.
    if (/[\p{L}\p{N}]/u.test(token)) w.p = Math.min(w.p, Math.exp(logprob));
  }
  return words.some((w) => w.p < MIN_VALUE_TOKEN_PROB && normalizeWords(w.text).some((x) => !NO_ANSWER.has(x)));
}

/** The words that carry this part of an answer were transcribed with little confidence. Null: judge by all words. */
export function doubtfulIn(t: UtteranceTurn, part: string | null): boolean {
  if (part === null) return doubtfulWords(t);
  const p = valueTokenMinProb(t.logprobs, part);
  if (p !== null) return p < MIN_VALUE_TOKEN_PROB;
  // Spoken differently than written ("four three zero ..."): any doubtful word may belong to it.
  return doubtfulWords(t);
}
/** Every word of the value was said, in order and together. */
export const heardTogether = (said: string, value: string): boolean => saidTogether(said, value);

function groundName(i: GroundingInput): Grounding {
  if (typeof i.value !== "string") return no("INVALID_VALUE", "Ask for the name again.");
  const about = i.field.aboutSpeaker ? "speaker" : "other";
  const support = evaluateProposalSupport({ kind: "utterances", turns: [...i.allTurns] }, i.value, { about });
  const r = support.resolution;
  const words = (r?.status === "resolved" && r.source === "spoken" ? r.candidate! : "").split(/\s+/).filter(Boolean);
  if (words.length > 1) {
    // "Daniel Example" answers a first-name question with its first word and a last-name question with its last.
    const part = i.field.address.fieldId.endsWith("last_name") ? words.at(-1)! : words[0]!;
    if (sameName(part, i.value)) return yes(part);
    if (!sameName(words.join(" "), i.value)) return no("NOT_WHAT_WAS_SAID", "Say you did not catch the name clearly and ask for it again.");
  }
  if (support.verdict === "supported") return yes(support.value ?? i.value);
  if (support.verdict === "uncertain") {
    if (support.reason === "transcript_unavailable" || support.reason === "transcript_unreliable") return no("TRANSCRIPT_UNCERTAIN", "Say you did not catch that and ask for the name again.");
    const hint = support.reason.includes(": ") ? support.reason.split(": ").slice(1).join(": ") : "the spelling";
    return no("SPELLING_UNCERTAIN", `Ask only about ${hint.replace(/ \(ask them to spell it\)/, "")}; ask the user to spell it slowly.`);
  }
  if (r?.status === "third_party") return no("WRONG_PERSON", about === "speaker" ? "The user named somebody else. Ask for their own name." : "The user gave their own name. Ask for the name of the person this question is about.");
  return no("NOT_WHAT_WAS_SAID", "Say you did not catch the name clearly and ask for it again.");
}

function groundBoolean(i: GroundingInput, latest: string): Grounding {
  const want = i.value === true || i.value === "yes" ? "yes" : i.value === false || i.value === "no" ? "no" : null;
  // "Yes" only means something as the reply to this question.
  if (!i.asked) return no("NOT_ASKED_YET", "Ask exactly this question first, then wait for the answer.");
  const said = yesFromPhrases(i, latest);
  if (said === "unclear" || want === null) return no("ANSWER_YES_OR_NO", "Ask the question again and ask for a clear yes or no.");
  return said === want ? yes(want) : no("NOT_WHAT_WAS_SAID", "Ask the question again and ask for a clear yes or no.");
}

/** Yes or no, also from the words of a yes listed for this question ("U.S. citizen"). Any "no" word keeps the plain reading. */
export function yesFromPhrases(i: Pick<GroundingInput, "phrases">, said: string): Polarity {
  const plain = readYesNo(said);
  if (plain !== "unclear" || !i.phrases.yes?.length || readPostpone(said).later) return plain;
  return matchChoices(said, [{ value: "yes", label: "yes" }], { yes: i.phrases.yes }).length === 1 && !/\b(?:not|no|never|dont|don['’]t|isn['’]?t|aren['’]?t|maybe|think)\b/i.test(said) ? "yes" : "unclear";
}

/** Options named in the text. Longer phrases win, so "self-employed" is not also "employed". */
export function matchChoices(said: string, choices: FieldView["choices"], phrases: GroundingInput["phrases"]): string[] {
  let words = ` ${normalizeWords(said).join(" ")} `;
  const candidates = choices
    .flatMap((c) => [c.label, c.label.replace(/\([^)]*\)/g, ""), ...(phrases[c.value] ?? [])].map((p) => ({ value: c.value, phrase: normalizeWords(p.replace(/[-–—/]/g, " ")).join(" ") })))
    .filter((c) => c.phrase)
    .sort((a, b) => b.phrase.length - a.phrase.length);
  const found = new Set<string>();
  for (const c of candidates) {
    if (words.includes(` ${c.phrase} `)) {
      found.add(c.value);
      words = words.replaceAll(` ${c.phrase} `, " | ");
    }
  }
  return choices.map((c) => c.value).filter((v) => found.has(v));
}

const listChoices = (f: FieldView) => f.choices.slice(0, 5).map((c) => c.label).join("; ");

function groundChoices(i: GroundingInput, latest: string, several: boolean): Grounding {
  const wanted = (Array.isArray(i.value) ? i.value : [i.value]).map(String);
  if (wanted.length === 0 || wanted.some((v) => !i.field.choices.some((c) => c.value === v))) return no("INVALID_VALUE", `Ask the user to choose: ${listChoices(i.field)}.`);
  const said = latest.replace(/[-–—/]/g, " ");
  let heard = matchChoices(said, i.field.choices, i.phrases);
  const none = i.field.choices.find((c) => i.field.input.exclusive.includes(c.value));
  const w = normalizeWords(latest);
  // "None" needs no question to have been heard to the end (the user may have answered while it was said); a bare "no" does.
  const noneSaid = w.length <= 3 && (hasPhrase(w, "none") || hasPhrase(w, "nothing") || hasPhrase(w, "no one") || hasPhrase(w, "nobody"));
  if (heard.length === 0 && none && (noneSaid || (i.asked && (readPlainYesNo(latest) === "no" || hasPhrase(w, "none") || hasPhrase(w, "no one") || hasPhrase(w, "nobody") || hasPhrase(w, "nothing"))))) heard = [none.value];
  if (heard.length === 0) return no("CHOICE_UNCLEAR", `It was not clear which choice the user meant. Offer the choices: ${listChoices(i.field)}.`);
  // Two choices in one sentence for a single answer, or options the model left out or added.
  if (!several && heard.length > 1) return no("SEVERAL_READINGS", "The user named more than one choice. Ask which one it is.");
  if (!same(heard, wanted)) return no("NOT_WHAT_WAS_SAID", several ? "Say which choices you heard and ask the user to name all that apply." : `Ask the user to choose: ${listChoices(i.field)}.`);
  return yes(several ? heard : heard[0]);
}

function groundFrequency(i: GroundingInput, latest: string): Grounding {
  const heard = readFrequencies(latest);
  if (heard.length > 1) return no("FREQUENCY_AMBIGUOUS", "That can mean two different things. Ask: is that twice a month, every two weeks, or once a month?");
  if (heard.length === 1) return heard[0] === i.value ? yes(i.value) : no("NOT_WHAT_WAS_SAID", "Ask how often, and offer: every week, every two weeks, twice a month, or once a month.");
  const other = matchChoices(latest, i.field.choices, i.phrases);
  if (other.length === 1 && other[0] === i.value) return yes(i.value);
  return no("CHOICE_UNCLEAR", "Ask how often, and offer: every week, every two weeks, twice a month, or once a month.");
}

function groundDate(i: GroundingInput, latest: string): Grounding {
  const partial = i.field.input.partialDate;
  const usable = (t: string) => readDates(t).filter((d) => d.iso !== null && (d.problem === null || partial));
  // A complete date in the latest turn wins (a correction); otherwise the parts given since the question.
  const dates = windows(i.turns).map(usable).find((d) => d.length > 0) ?? [];
  if (dates.length > 1) {
    const corrected = /\b(no|sorry|actually|i mean|wait)\b/i.test(latest);
    return corrected && dates.at(-1)!.iso === i.value ? yes(i.value) : no("SEVERAL_READINGS", "The user gave more than one date. Ask which one is right.");
  }
  if (dates.length === 1) return dates[0]!.iso === i.value ? yes(i.value) : no("NOT_WHAT_WAS_SAID", "Ask for the date again: month, day and year.");
  // Said in pieces since the question: "August" ... "2027" ... "twelve". Each part once; nothing is filled in.
  const parts = readDateParts(i.turns.map((t) => t.transcript!));
  if (parts.iso) return parts.iso === i.value ? yes(i.value) : no("NOT_WHAT_WAS_SAID", "Ask for the date again: month, day and year.");
  const missing = !parts.several && !partial ? missingDatePart(parts) : null;
  if (missing) return no("DATE_INCOMPLETE", `Ask only: "${missing}"`, { question: missing });
  const seen = readDates(text(i.turns));
  if (seen.some((d) => d.problem === "IMPOSSIBLE")) return no("DATE_IMPOSSIBLE", "That date does not exist. Ask for the month, day and year again.");
  if (seen.some((d) => d.problem === "NO_YEAR" || d.problem === "SHORT_YEAR")) return no("DATE_INCOMPLETE", "Ask for the year with all four digits. Do not fill it in yourself.");
  if (seen.some((d) => d.problem === "NO_DAY")) return no("DATE_INCOMPLETE", "Ask for the missing month or day. Do not fill it in yourself.");
  return no("NOT_WHAT_WAS_SAID", "Ask for the date: month, day and year.");
}

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** The question for what is still missing of a date said in pieces. Null: too little to build on. */
function missingDatePart(p: ReturnType<typeof readDateParts>): string | null {
  const month = p.month === null ? null : MONTH_NAMES[p.month - 1]!;
  if (month && p.year !== null && p.day === null) return `Which day in ${month} ${p.year}?`;
  if (month && p.day !== null && p.year === null) return `${month} ${p.day}, and which year?`;
  if (month && p.day === null && p.year === null) return `Which day in ${month}, and which year?`;
  if (!month && p.year !== null) return p.day !== null ? `Which month? I have the ${p.day}${["th", "st", "nd", "rd"][p.day % 10 < 4 && Math.floor(p.day / 10) !== 1 ? p.day % 10 : 0]}, ${p.year}.` : `Which month and day in ${p.year}?`;
  return null;
}

function groundInteger(i: GroundingInput, latest: string): Grounding {
  const n = Number(i.value);
  const w = normalizeWords(latest);
  const heard = readAmounts(latest);
  if (heard.length === 0 && w.includes("one")) heard.push(1);
  if (heard.length === 0 && w.some((x) => x === "twins")) heard.push(2);
  if (heard.length > 1) return no("SEVERAL_READINGS", "The user gave more than one number. Ask which one is right.");
  if (heard.length === 0) return no("NOT_WHAT_WAS_SAID", "Ask for the number again.");
  if (heard[0]! > MAX_COUNT) return no("NOT_WHAT_WAS_SAID", "That number can't be right for this question. Ask for the number again.");
  return heard[0] === n ? yes(n) : no("NOT_WHAT_WAS_SAID", "Ask for the number again.");
}

function groundMoney(i: GroundingInput, latest: string): Grounding {
  const v = (i.value !== null && typeof i.value === "object" && !Array.isArray(i.value) ? i.value : { amount: i.value }) as { amount?: unknown };
  const proposed = Number(String(v.amount ?? "").replace(/[$,\s]/g, ""));
  if (String(v.amount ?? "").trim() === "" || !Number.isFinite(proposed)) return no("INVALID_VALUE", "Ask for the amount again.");
  const heard = readAmounts(withoutHowOften(latest));
  if (heard.length === 0 && readsAsZero(latest)) heard.push(0);
  // Not knowing an amount is never zero.
  if (heard.length === 0 && readPostpone(latest).later) return no("USER_POSTPONED", "The user does not know the amount. Use defer_question. Never record zero for an unknown amount.");
  if (heard.length > 1) return no("SEVERAL_READINGS", "The user gave more than one amount. Ask which one is right.");
  const amount = heard[0] ?? i.amount;
  if (amount === null || amount === undefined) return no("NOT_WHAT_WAS_SAID", "Ask for the amount again.");
  if (Math.abs(amount - proposed) > 0.004) return no("NOT_WHAT_WAS_SAID", "Ask for the amount again.", {});
  if (!i.field.input.grossOnly) return yes(String(amount));
  // "How much do you earn, before taxes?" - "900 dollars.": the question already said before taxes, so the amount is.
  const asksGross = i.asked && heard.length === 1 && /\bbefore taxes\b/i.test(i.field.question);
  const basis = readPayBasis(text(i.turns)) ?? (i.basisAsked && readYesNo(latest) === "yes" ? "gross" : i.basisAsked && readYesNo(latest) === "no" ? "net" : asksGross ? "gross" : null);
  if (basis === "net") return no("NET_PAY", "The form needs the amount before taxes. Ask for the pay before taxes, or offer to skip it for now.");
  if (basis !== "gross") return no("BASIS_MISSING", "Ask only: is that amount before taxes?", { amount });
  return yes({ amount: String(amount), basis: "gross" });
}

export interface PeopleHeard {
  ids: string[];
  /** A name that fits more than one person. */
  ambiguous: boolean;
}

const RELATION_WORDS = ["husband", "wife", "spouse", "partner", "son", "daughter", "mother", "father", "mom", "dad", "brother", "sister", "grandmother", "grandfather", "child", "stepson", "stepdaughter", "nephew", "niece"];
const SAME_RELATION: Record<string, string> = { mom: "mother", dad: "father" };

/** Finds known household members by first name, relationship or "me". Never creates or guesses one. */
export function readPeople(said: string, people: readonly PersonView[], speakerIsPrimary: boolean): PeopleHeard {
  const w = normalizeWords(said.replace(/['’]s\b/g, ""));
  const ids = new Set<string>();
  let ambiguous = false;
  const bare = (p: PersonView) => normalizeWords((p.name ?? "").replace(/\(person \d+\)/i, "")).join(" ");
  for (const name of new Set(people.map(bare).filter(Boolean))) {
    if (!hasPhrase(w, name)) continue;
    const hits = people.filter((p) => bare(p) === name);
    const numbered = hits.filter((p) => hasPhrase(w, `person ${p.number}`));
    if (numbered.length === 1) ids.add(numbered[0]!.recordId);
    else if (hits.length > 1) ambiguous = true;
    else ids.add(hits[0]!.recordId);
  }
  for (const r of RELATION_WORDS) {
    if (!w.includes(r)) continue;
    const hits = people.filter((p) => p.relationship && normalizeWords(p.relationship).some((x) => (SAME_RELATION[x] ?? x) === (SAME_RELATION[r] ?? r)));
    // "my daughter Lucia" is already settled by the name.
    if (hits.some((p) => ids.has(p.recordId))) continue;
    if (hits.length === 1 && speakerIsPrimary) ids.add(hits[0]!.recordId);
    else if (hits.length > 1) ambiguous = true;
  }
  const primary = people.find((p) => p.isPrimary);
  if (speakerIsPrimary && primary && (w.some((x) => ["me", "mine", "myself"].includes(x)) || (ids.size === 0 && w.some((x) => ["i", "im", "ive"].includes(x))))) ids.add(primary.recordId);
  if (["everyone", "everybody", "all of us", "all of them", "the whole family"].some((p) => hasPhrase(w, p)) || (people.length === 2 && (hasPhrase(w, "both of us") || hasPhrase(w, "both")))) people.forEach((p) => ids.add(p.recordId));
  return { ids: people.map((p) => p.recordId).filter((id) => ids.has(id)), ambiguous };
}

function groundPeople(i: GroundingInput, latest: string): Grounding {
  const allowed = i.people.filter((p) => i.field.choices.some((c) => c.value === p.recordId));
  const names = allowed.map((p) => p.label).join(", ");
  const wanted = (Array.isArray(i.value) ? i.value : [i.value]).map(String);
  if (wanted.some((v) => !allowed.some((p) => p.recordId === v))) return no("INVALID_VALUE", `Ask which of these people it is: ${names}.`);
  const heard = readPeople(latest, i.people, i.speakerIsPrimary);
  if (heard.ambiguous) return no("PERSON_UNCLEAR", "That could be more than one person. Ask which one, using the person number.");
  if (heard.ids.length === 0) return no("PERSON_UNCLEAR", `Ask which of these people it is: ${names}.`);
  return same(heard.ids, wanted) ? yes(heard.ids) : no("NOT_WHAT_WAS_SAID", `Ask who exactly, out of: ${names}.`);
}

/** Every word of the value was said, in order and together. */
function saidTogether(said: string, value: string): boolean {
  const w = normalizeWords(said);
  const v = normalizeWords(value);
  return v.length > 0 && w.some((_, k) => v.every((x, n) => w[k + n] === x));
}

/** "I work at Green Garden." answers with "Green Garden": the words around the answer are not part of it. */
const LEAD_INS = [
  /^(?:well|so|um|uh|yes|yeah|okay|ok|sure|oh)[,.]?\s+/i,
  /^(?:i|we|he|she|they)(?:['’]m| am| is| are|['’]s|['’]re)?\s+(?:currently\s+)?(?:work|works|working|employed)(?:\s+(?:at|for|in|by|with|as))?\s+/i,
  /^(?:i|we|he|she|they)\s+(?:do|does)\s+(?=\S)/i,
  /^(?:(?:my|his|her|their|our|the)\s+(?:\w+\s+){0,2}(?:name\s+)?(?:is|are)|(?:it|that|this)(?:['’]s|\s+is)|(?:he|she)(?:['’]s|\s+is)|(?:it|that)(?:['’]s| is)\s+called|it(?:['’]s)?\s+called|called|named)\s+/i,
  /^(?:my|his|her|their|[\p{L}]+['’]s)\s+(?=(?:husband|wife|spouse|partner|son|daughter|mother|father|mom|dad|brother|sister|step\w+|grand\w+|niece|nephew|child|uncle|aunt|cousin)\b)/iu,
];
export function answerOnly(value: string): string {
  let s = value.trim();
  for (let changed = true; changed; ) {
    changed = false;
    for (const re of LEAD_INS) {
      const n = s.replace(re, "");
      if (n !== s && n.trim()) {
        s = n.trim();
        changed = true;
      }
    }
  }
  return s.replace(/[\s.,;!?]+$/, "");
}

function groundText(i: GroundingInput): Grounding {
  const value = typeof i.value === "string" ? answerOnly(i.value) : "";
  // "Hello, who's on the way?" answers nothing.
  if (i.turns.at(-1)!.transcript!.includes("?")) return no("NOT_WHAT_WAS_SAID", "The user asked something instead of answering. Respond to it and ask the question again.");
  if (!value) return no("INVALID_VALUE", "Ask the question again.");
  // "Yes." to "How is June related to you?" is no relationship.
  if (readYesNo(value) !== "unclear" && readPlainYesNo(value) !== "unclear") return no("NOT_WHAT_WAS_SAID", "The user only said yes or no. Ask the question again.");
  if (kindOf(value) !== null && wrongKind(i.field, value)) return no("NOT_WHAT_WAS_SAID", "Say what you heard is not clear and ask the user to repeat it.");
  const turns = i.turns.slice(-2);
  const t = [...turns].reverse().find((x) => saidTogether(x.transcript!, value));
  if (!t) return no("NOT_WHAT_WAS_SAID", "Say what you heard is not clear and ask the user to repeat it.");
  if (!confident([t], value)) return no("TRANSCRIPT_UNCERTAIN", "Say you did not catch that clearly and ask the user to repeat or spell it.");
  return yes(value);
}

/** The last reply, the last two, and so on: an answer split by pauses is complete at the first window that fits, and earlier tries do not mix in. */
const windows = (turns: readonly UtteranceTurn[]) => turns.map((_, n) => text(turns.slice(turns.length - 1 - n)));

function groundPhone(i: GroundingInput): Grounding {
  const want = String(i.value).replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
  const clean = (t: string) => readPhoneDigits(t).replace(/^1(?=\d{10}$)/, "");
  // An amount or a date said in between has digits too, and none of them belongs to the number.
  const heard = windows(i.turns.filter((t) => !["amount", "date", "address", "zip", "frequency", "duration"].includes(kindOf(t.transcript!) ?? ""))).map(clean).find((d) => d.length === 10);
  if (heard === undefined) {
    // What was said since the last reply without digits, in order: kept, and only the rest is asked for.
    let digits = "";
    for (const t of [...i.turns].reverse()) {
      const d = clean(t.transcript!);
      if (!d) break;
      digits = d + digits;
    }
    if (digits.length > 10) return no("PART_MISSING", "That was more than ten digits. Ask for the whole number again.", { question: "I heard more than ten digits. The form takes a ten-digit number, without a country code. Could you say it again, please?" });
    if (digits.length >= 3) return no("PART_MISSING", "Ask only for the rest of the number.", { question: `I have ${digits.match(/.{1,3}/g)!.join(" ")}. What are the last ${10 - digits.length === 1 ? "digit" : `${10 - digits.length} digits`}?` });
    return no("PART_MISSING", "The number needs ten digits. Ask for the whole number, digit by digit.");
  }
  if (heard === want) return yes(want);
  // Manual call of 2026-12-23: a number said as two groups of five was heard right, and the model sent it with a
  // country or trunk prefix the user never said ("+91", "0"). The form takes ten digits: what was heard is kept, the prefix is not.
  const prefix = want.length > heard.length && want.endsWith(heard) ? want.slice(0, -heard.length) : null;
  if (prefix !== null && prefix.length <= 3 && !readPhoneDigits(text(i.turns)).endsWith(want)) return yes(heard);
  return no("NOT_WHAT_WAS_SAID", "Ask for the whole number again, digit by digit.");
}

function groundEmail(i: GroundingInput): Grounding {
  // An address split by a pause ("s one smith" ... "at example dot com") is complete at the first window that has one.
  let heard = windows(i.turns).map(readEmails).find((r) => r.length > 0) ?? [];
  // "Priya" ... (asked for the rest) ... "gmail.com": the domain alone completes the name said just before it.
  const latest = i.turns.at(-1)!.transcript!.trim(), before = i.turns.at(-2)?.transcript ?? "";
  if (heard.length === 0 && before && /^[a-z0-9-]+(?:\.[a-z0-9-]+)+\.?$/i.test(latest) && !/@|\bat\b/i.test(before)) heard = readEmails(`${before.replace(/[.,]\s*$/, "")} at ${latest}`);
  if (heard.length === 0) {
    // Only one half was heard: ask for the other half, not for the whole address again.
    const all = text(i.turns).toLowerCase();
    const domain = /(?:^|\s)(?:@|at)\s*([a-z0-9-]+(?:(?:\.|\s+dot\s+)[a-z0-9-]+)+)/.exec(all)?.[1];
    if (domain) return no("PART_MISSING", "Ask only for the part before the at sign.", { question: `What comes before "at ${domain.replace(/\s+dot\s+|\./g, " dot ")}"?` });
    const words = normalizeWords(all);
    if (words.length > 0 && words.length <= 4 && !/@|\bat\b/.test(all) && kindOf(all) === null && readYesNo(all) === "unclear") return no("PART_MISSING", "Ask only for the part after the at sign.", { question: "And what comes after the at sign?" });
    return no("NOT_WHAT_WAS_SAID", "Ask for the email address again, slowly, or suggest typing it on screen.");
  }
  // The words can allow more than one reading ("one" or "1"): the model must have heard one of them.
  const want = String(i.value).trim().toLowerCase();
  return heard.includes(want) ? yes(want) : no("NOT_WHAT_WAS_SAID", "Ask the user to repeat the email address slowly, or suggest typing it on screen.");
}

export const STREET: Record<string, string> = { st: "street", ave: "avenue", av: "avenue", rd: "road", dr: "drive", ln: "lane", blvd: "boulevard", ct: "court", pl: "place", hwy: "highway", pkwy: "parkway", cir: "circle", ter: "terrace", n: "north", s: "south", e: "east", w: "west", apt: "apartment", ste: "suite" };
const expand = (s: string) => normalizeWords(s).map((w) => STREET[w] ?? w);

function groundAddress(i: GroundingInput): Grounding {
  if (i.value === null || typeof i.value !== "object" || Array.isArray(i.value)) return no("INVALID_VALUE", "Ask for the address again.");
  const v = i.value as Record<string, unknown>;
  const said = text(i.turns);
  const words = expand(said);
  const digits = readDigits(said);
  const heard = (part: unknown) => {
    const p = expand(String(part));
    return p.length > 0 && p.every((x) => words.includes(x) || (/^\d+$/.test(x) && digits.includes(x)));
  };
  const parts: [key: string, name: string][] = [["line1", "street address"], ["city", "city"], ["state", "state"], ["zip", "zip code"]];
  for (const [key, name] of parts) {
    const value = v[key];
    if (typeof value !== "string" || !value.trim()) return no("PART_MISSING", `Ask for the ${name}.`);
    // "OH" and "Ohio" are the same state.
    // "Neal" of "Neal Street" is no city.
    if (key === "city" && partOfStreet(said, value)) return no("PART_MISSING", "The city was not clear. Ask for the city.");
    const ok = heard(value) || (key === "state" && Object.entries(US_STATES).some(([code, name]) => [code, name].some((x) => x.toLowerCase() === value.trim().toLowerCase()) && (heard(code) || heard(name))));
    if (!ok) return no(words.length && key !== "line1" ? "PART_MISSING" : "NOT_WHAT_WAS_SAID", `The ${name} was not clear. Ask for the ${name}.`);
  }
  const raw: Record<string, string> = Object.fromEntries(parts.map(([k]) => [k, String(v[k]).trim()]));
  for (const key of ["unit", "county"]) if (typeof v[key] === "string" && (v[key] as string).trim()) {
    if (!heard(String(v[key]).replace(/county/i, ""))) return no("NOT_WHAT_WAS_SAID", `The ${key} was not clear. Ask for the ${key}.`);
    raw[key] = (v[key] as string).trim();
  }
  return yes(raw);
}

/** Whether the latest turn clearly contains an answer of this type, so that the reply must start with the tool call. */
export function soundsLikeAnswer(i: Omit<GroundingInput, "value">): boolean {
  const latest = i.turns.at(-1)?.transcript;
  if (!latest || voiceSupport(i.field) !== "voice") return false;
  switch (i.field.dataType) {
    case "person_name": {
      const r = resolveNameEvidence(i.allTurns.filter((t) => t.status === "completed" && t.transcript !== null).map((t) => ({ userTurnSeq: t.userTurnSeq, transcript: t.transcript!, logprobs: t.logprobs ?? null })), { about: i.field.aboutSpeaker ? "speaker" : "other" });
      return r.status === "resolved" || r.status === "ambiguous";
    }
    case "boolean": return i.asked && yesFromPhrases(i, latest) !== "unclear";
    case "enum": return readFrequencies(latest).length > 0 || matchChoices(latest, i.field.choices, i.phrases).length > 0;
    case "multi_select": return matchChoices(latest, i.field.choices, i.phrases).length > 0;
    case "date": return readDates(latest).length > 0 || readDateParts(i.turns.map((t) => t.transcript ?? "")).iso !== null;
    case "integer": case "money": return readAmounts(latest).length > 0 || readsAsZero(latest) || i.basisAsked;
    case "record_refs": return readPeople(latest, i.people, i.speakerIsPrimary).ids.length > 0;
    case "phone": return readPhoneDigits(latest).length >= 7;
    case "email": return readEmails(latest).length > 0;
    case "address": return Object.keys(readAddress(latest, null)).length > 0;
    default: return false;
  }
}

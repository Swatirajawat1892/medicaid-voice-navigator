import { normalizeWords } from "../harness/confirmation-evidence";
import { wantsChange } from "./intent";
import { readFrequencies, readPhoneDigits } from "./speech";

/**
 * What an answer clearly is, if it is nothing else: an amount of money cannot be a city, a date cannot be a name.
 *
 * Only whole answers are judged. One word that does not belong to the kind is enough to say nothing: "900 dollars" is an
 * amount, "900 Dollar Street" and "Dollar General" are not. A wrong "I don't know" costs a read-back; a wrong verdict would
 * keep somebody from giving their real answer.
 */
export type AnswerKind = "amount" | "frequency" | "date" | "phone" | "email" | "zip" | "address" | "duration" | "verdict" | "request";

/** How the kind is called when the user is told. The last two are not called anything. */
const NAMES: Partial<Record<AnswerKind, string>> = { amount: "an amount of money", frequency: "how often something happens", date: "a date", phone: "a phone number", email: "an email address", zip: "a ZIP code", address: "a street address", duration: "a length of time" };
export const soundedLike = (kind: AnswerKind): string | null => (NAMES[kind] ? `That sounded like ${NAMES[kind]}` : null);

const set = (s: string) => new Set(s.split(" "));
const NUMBER = set("zero oh one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand double triple first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth twentieth thirtieth");
const isNumber = (w: string) => /^\d+(?:st|nd|rd|th)?$/.test(w) || NUMBER.has(w);
/** Words of a sentence around any answer. */
const AROUND = set("i im ive my me mine we were our he hes his she shes her they their it its is are was thats that this the a an and of for in on at about around um uh so well yes yeah no okay ok please think");
const MONEY = set("dollar dollars bucks cent cents usd before after tax taxes deductions gross net pay paid pays make makes made earn earns earned get gets got income salary wage wages per each every other week weeks weekly biweekly month months monthly year years yearly hour hourly day twice once");
const OFTEN = set("per each every other second two week weeks weekly biweekly bi month months monthly semi semimonthly bimonthly year years yearly annually once twice times paid get gets fortnight fortnightly");
const MONTHS = set("january february march april may june july august september october november december jan feb mar apr jun jul aug sep sept oct nov dec");
const DATING = set("born birthday birth date day");
const CALLING = set("number phone cell mobile telephone call home work area code");
const TIME = set("hour hours minute minutes day days week weeks month months year years");
const VERDICT = set("yes yeah yep no nope that thats this it its is isnt not right correct wrong incorrect true quite all totally absolutely exactly sorry sir maam thank thanks you um uh okay ok");
const LIVING = set("live lives living address home north south east west apartment apt unit suite");
const STREET = /\b(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|hundred|thousand)\s+(?:[\p{L}'’]+\s+){0,4}(?:street|st|avenue|ave|road|rd|drive|dr|lane|ln|boulevard|blvd|court|highway|hwy|parkway|circle|terrace)\b/iu;
const AMOUNT = /\$\s?\d|\b(?:before|after) (?:tax|taxes|deductions)\b/i;
const CALLS = /\b(?:before|after) taxes\b|^(?:dollars|bucks)\b/;

/** Besides the street there is only what belongs to an address. */
function isStreetOnly(said: string): boolean {
  const rest = said.replace(STREET, " ");
  if (AMOUNT.test(rest) || /\b(?:dollars|bucks|cents|name)\b/i.test(rest)) return false;
  return /\b\d{5}\b/.test(rest) || normalizeWords(rest).every((x) => isNumber(x) || AROUND.has(x) || LIVING.has(x));
}

export function kindOf(said: string): AnswerKind | null {
  const w = normalizeWords(said.replace(/[-–—/]/g, " ").replace(/(\d)[,.](?=\d)/g, "$1"));
  if (w.length === 0) return null;
  const only = (...sets: ReadonlySet<string>[]) => w.every((x) => isNumber(x) || AROUND.has(x) || sets.some((s) => s.has(x)));
  const numbers = w.filter(isNumber).length;
  if (/^\S*[^\s@]+@[^\s@]+\.[^\s@]+$/.test(said.trim().split(/\s+/).at(-1) ?? "") && w.length <= 10) return "email";
  if (only(MONEY) && (AMOUNT.test(said) || CALLS.test(w.join(" ")) || w.some((x, i) => i > 0 && isNumber(w[i - 1]!) && ["dollar", "dollars", "bucks", "cents"].includes(x)))) return "amount";
  if (only(CALLING) && !w.some((x) => ["no", "not"].includes(x)) && [10, 11].includes(readPhoneDigits(said).length)) return "phone";
  if (numbers > 0 && w.some((x) => x === "zip" || x === "zipcode") && only(set("zip zipcode code"))) return "zip";
  if (STREET.test(said) && isStreetOnly(said)) return "address";
  if (readFrequencies(said).length > 0 && only(OFTEN)) return "frequency";
  if ((w.some((x, i) => MONTHS.has(x) && (isNumber(w[i + 1] ?? "") || isNumber(w[i - 1] ?? "") || (["of", "the"].includes(w[i - 1] ?? "") && isNumber(w[i - 2] ?? "")) || (w[i + 1] === "the" && isNumber(w[i + 2] ?? "")))) && only(MONTHS, DATING)) || /^\D*\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\.?$/.test(said.trim()) && only(DATING)) return "date";
  if (/\b(?:in|since) (?:19|20)\d\d\W*$/i.test(said) && only(DATING)) return "date";
  if (w.some((x, i) => TIME.has(x) && isNumber(w[i - 1] ?? "")) && only(TIME, set("work works working old ago"))) return "duration";
  if (w.every((x) => VERDICT.has(x)) && w.some((x) => ["right", "correct", "wrong", "incorrect", "true"].includes(x))) return "verdict";
  if (wantsChange(said) && /\b(?:need|want|like|please|can you|could you|have) (?:\w+ ){0,2}(?:change|fix|update|correct)\b|^\W*(?:change|update|correct) (?:my|his|her|their|our)\b/i.test(said)) return "request";
  return null;
}
/** Amounts taken out: "I need to change my pay to 900 dollars" has no number that could be a house or a ZIP code. */
export const withoutAmounts = (said: string): string =>
  said.replace(/\$\s?[\d,]+(?:\.\d+)?/g, " ").replace(new RegExp(`\\b(?:\\d[\\d,.]*|${[...NUMBER].join("|")})(?:[\\s-]+(?:${[...NUMBER].join("|")}|and(?= ${"(?:" + [...NUMBER].join("|") + ")"})))*\\s+(?:dollars|bucks|cents)\\b`, "gi"), " ").replace(/\b(?:before|after) (?:taxes|tax|deductions)\b/gi, " ");

const COUNT = `(?:\\d+|${[...NUMBER].filter((x) => !["first", "oh"].includes(x)).join("|")})`;
/** "900 every two weeks": the number that says how often is no amount. Hours stay: with an hourly wage nothing is clear yet. */
export const withoutHowOften = (said: string): string => said.replace(new RegExp(`\\bevery\\s+${COUNT}\\s+(?:days|weeks|months)\\b|\\b${COUNT}\\s+times\\s+(?:a|per|each)\\b`, "gi"), " ");

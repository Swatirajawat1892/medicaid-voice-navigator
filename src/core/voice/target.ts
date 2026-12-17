import type { FieldView } from "../application/view";
import { EVERYDAY, STOP } from "./context";
import { mentions, plainWords } from "./prompts";
import { readDates, readEmails, readFrequencies, readPhoneDigits } from "./speech";
import type { ViewIndex } from "./steps";

/**
 * How well a request to change something fits a confirmed answer, by the user's words alone. Nothing here knows what the model
 * named. Names of people and entries say whose answer it is, not which one, so they do not count.
 */
export interface Fit { field: FieldView; score: number }

const RELATION = /\b(?:is|as|to)\s+(?:(?:my|his|her|their|a|the)\s+)?(?:husband|wife|spouse|partner|son|daughter|mother|father|mom|dad|brother|sister|grand\w+|child|step\w+|nephew|niece|uncle|aunt|cousin)\b/i;
const NOT_A_TOPIC = new Set([...STOP, ..."need something about like at way again now please go going there".split(" ")]);

/** The new value is of this kind: "change Daniel to July 3rd, 1986" can only be about a date. */
function sameKind(f: FieldView, said: string, relationship: string | null): boolean {
  switch (f.dataType) {
    case "date": return readDates(said).length > 0;
    case "money": return /\$\s?\d|\bdollars\b|\b(?:before|after) tax/i.test(said);
    case "phone": return readPhoneDigits(said).length >= 10;
    case "email": return readEmails(said).length > 0;
    case "enum": return f.choices.some((c) => c.value === "twice_monthly") && readFrequencies(said).length > 0;
    default: return f.address.fieldId === relationship && RELATION.test(said);
  }
}

/** Confirmed answers these words are about, best first. Empty: the words do not say which answer is meant. */
export function fitsOf(ix: ViewIndex, said: string): Fit[] {
  const entries = [...ix.groups.values()].filter((g) => !g.isPeople).flatMap((g) => g.records).flatMap((r) => r.fields.filter((f) => f.confirmed && f.dataType === "text").map((f) => f.confirmed!));
  /** Jobs, income and so on, with the names they have. */
  const jobs = new Map([...ix.groups.values()].filter((g) => !g.isPeople).flatMap((g) => g.records).map((r) => [r.recordId, r.fields.filter((f) => f.confirmed && f.dataType === "text").map((f) => f.confirmed!)]));
  const names = new Set([...ix.people.map((p) => p.label), ...entries].flatMap(plainWords));
  const all = plainWords(said);
  // "Number 2" says which entry. "My phone number" is a topic.
  const words = new Set(plainWords(said.replace(/\bnumber (?:\d+|one|two|three|four|five|six|seven|eight|nine)\b/gi, " ")).filter((w) => !NOT_A_TOPIC.has(w)));
  return [...ix.fields.values()].flatMap((f) => {
    if (f.confirmed === null) return [];
    const everyday = new Set(plainWords(f.address.fieldId === ix.view.relationshipFieldId ? "relationship relation related" : (EVERYDAY[f.dataType] ?? ""))), topic = new Set([...plainWords(f.question), ...everyday].filter((w) => !names.has(w)));
    let score = [...words].filter((w) => topic.has(w)).length;
    // "My address" is the address itself before it is a question that mentions one.
    if ([...words].some((w) => everyday.has(w))) score++;
    if (sameKind(f, said, ix.view.relationshipFieldId)) score++;
    // "My employer Sample Bakery": the answer as it is now. Alone it only names the entry.
    if (score > 0 && f.dataType === "text" && mentions(all, f.confirmed)) score++;
    // "My address" is the person's own, not that of an employer who was not named.
    const entry = jobs.get(f.address.recordId ?? "");
    if (score > 0 && entry && !entry.some((name) => mentions(all, name))) score -= 0.5;
    return score > 0 ? [{ field: f, score }] : [];
  }).sort((a, b) => b.score - a.score);
}

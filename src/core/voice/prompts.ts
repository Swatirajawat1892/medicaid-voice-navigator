import type { FieldView } from "../application/view";
import { normalizeWords } from "../harness/confirmation-evidence";
import type { Step, ViewIndex } from "./steps";

/**
 * The question the user has to hear, written by the server, and whether a
 * reply really asked it. The model only speaks it: an acknowledgement, another
 * question or the same question about somebody else is not this question.
 */
export interface Prompt {
  /** The whole sentence: whose or which entry, the question, and the choices. */
  text: string;
  question: string;
  /** Names that belong in the question, and names that would make it another one. */
  names: string[];
  others: string[];
}

/** Words of a text, without possessive endings: "Daniel's" and "Daniel" are the same name. */
export const plainWords = (s: string): string[] => normalizeWords(s.replace(/['’]s\b/g, "").replace(/[-–—/]/g, " "));
export function mentions(words: readonly string[], phrase: string): boolean {
  const p = plainWords(phrase);
  return p.length > 0 && words.some((_, i) => p.every((w, k) => words[i + k] === w));
}

/** "Sample Bakery", or "Sample Bakery number 2" if another entry has the same name. Null: it has no name yet. */
export function entryNameOf(ix: ViewIndex, recordId: string | null): string | null {
  const g = [...ix.groups.values()].find((x) => !x.isPeople && x.records.some((r) => r.recordId === recordId));
  const name = (r: { fields: FieldView[] }) => r.fields.find((x) => x.confirmed !== null && ["text", "enum"].includes(x.dataType))?.confirmed ?? null;
  const own = g?.records.find((r) => r.recordId === recordId), mine = own ? name(own) : null;
  if (!g || !own || mine === null) return null;
  return g.records.some((r) => r !== own && plainWords(name(r) ?? "").join(" ") === plainWords(mine).join(" ")) ? `${mine} number ${own.number}` : mine;
}
/** The confirmed name of a job, income or coverage, if the list has more than one. */
function entryLabel(ix: ViewIndex, f: FieldView): { own: string | null; others: string[] } {
  const g = [...ix.groups.values()].find((x) => !x.isPeople && x.records.some((r) => r.recordId === f.address.recordId));
  if (!g || g.records.length < 2) return { own: null, others: [] };
  const own = g.records.find((r) => r.recordId === f.address.recordId)!, label = entryNameOf(ix, own.recordId);
  const mine = own.fields.find((x) => x.confirmed !== null && ["text", "enum"].includes(x.dataType));
  return { own: mine && mine.key !== f.key ? label : null, others: g.records.filter((r) => r !== own).map((r) => entryNameOf(ix, r.recordId)).filter((x): x is string => x !== null && x !== label) };
}

/** Whose answer this is and which entry it belongs to, as far as it has a name. */
export function ownerOf(ix: ViewIndex, f: FieldView): { who: string | null; others: string[] } {
  // The speaker, and nobody else listed: "For Priya:" in front of each question says nothing new to Priya.
  const owner = ix.personOf(f);
  const alone = owner !== null && owner !== undefined && owner.isPrimary && ix.view.speakerIsPrimary && ix.people.length === 1;
  const p = f.aboutSpeaker || alone ? null : owner;
  const entry = entryLabel(ix, f);
  const parts = [p && p.name !== null ? p.label : null, entry.own].filter((x): x is string => x !== null);
  const people = ix.people.filter((x) => x.name !== null && x.recordId !== p?.recordId).map((x) => x.label);
  return { who: parts.length ? parts.join(", ") : null, others: [...people, ...entry.others] };
}

const bare = (label: string) => label.replace(/\s*\([^)]*\)/g, "").trim();
/** Choices are read out unless the question already names them. */
function choices(f: FieldView): string {
  if (!["enum", "multi_select"].includes(f.dataType)) return "";
  const asked = plainWords(f.question);
  const open = f.choices.filter((c) => c.label !== "Other" && !f.input.exclusive.includes(c.value)).map((c) => bare(c.label));
  // "... Help Me Grow or WIC?", "... Social Security, unemployment or a pension?"
  if (open.length === 0 || /\bor\b|such as/i.test(f.question)) return "";
  if (f.choices.length > 0 && open.filter((c) => mentions(asked, c)).length >= 2) return "";
  const shown = open.length <= 5 ? open : open.slice(0, 3);
  const list = shown.length === 1 ? shown[0]! : `${shown.slice(0, -1).join("; ")}; or ${shown.at(-1)!}`;
  return ` ${open.length <= 5 ? "You can say" : "For example"}: ${list}.`;
}

export function promptFor(ix: ViewIndex, step: Step): Prompt | null {
  if (step.kind === "done") return null;
  if (!("field" in step)) return { text: step.prompt, question: step.prompt, names: ix.people.filter((p) => p.name !== null && mentions(plainWords(step.prompt), p.label)).map((p) => p.label), others: ix.people.filter((p) => p.name !== null && !mentions(plainWords(step.prompt), p.label)).map((p) => p.label) };
  const f = step.field;
  const { who, others } = ownerOf(ix, f);
  const words = plainWords(f.question);
  const missing = (who ?? "").split(", ").filter((x) => x && !mentions(words, x));
  const text = `${missing.length ? `For ${missing.join(", ")}: ` : ""}${f.question}${choices(f)}`;
  const part = step.kind === "answer" ? step.part : undefined;
  if (part) {
    const named = who !== null && part.key !== "which";
    return { text: `${named ? `For ${who}: ` : ""}${part.ask}`, question: part.ask, names: named ? who.split(", ") : [], others };
  }
  const all = plainWords(text);
  return { text, question: f.question, names: [...(who ?? "").split(", ").filter(Boolean)], others: others.filter((x) => !mentions(all, x)) };
}

/** Every question the form or a list can ask now, to notice that another one was asked. */
export const knownQuestions = (ix: ViewIndex): string[] => [...new Set([...[...ix.fields.values()].map((f) => f.question), ...[...ix.groups.values()].map((g) => g.morePrompt)])];

const SMALL = new Set("a an the of in or and to is are do does you your for on any has have i it be if".split(" "));
const NUMBERS: Record<string, string> = { zero: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10", eighteen: "18", nineteen: "19", ninety: "90" };
const memo = new Map<string, string[]>();
function content(s: string): string[] {
  const known = memo.get(s);
  if (known) return known;
  const c = contentWords(s);
  if (memo.size > 2_000) memo.clear();
  memo.set(s, c);
  return c;
}
const contentWords = (s: string) => [...new Set(plainWords(s.replace(/\s+Choose all that apply[^.?]*[.?]?/i, "")).filter((w) => !SMALL.has(w)).map((w) => NUMBERS[w] ?? w))];
const share = (want: readonly string[], said: ReadonlySet<string>) => (want.length === 0 ? 0 : want.filter((w) => said.has(w)).length / want.length);

/** Who a question is about when it uses no name. "Thank you" and "You can say" are not about the user. */
function subjects(words: readonly string[]): string {
  const t = ` ${words.join(" ")} `.replace(/ thank you /g, " ").replace(/ you can (?:also )?(?:say|type) /g, " ");
  return [/ (?:you|your|youre) /.test(t) ? "you" : "", / this person /.test(t) ? "this person" : "", ...new Set(t.match(/(?<= )person \d+(?= )/g) ?? [])].filter(Boolean).join();
}

/**
 * Did this reply leave the user with exactly this question? Small changes in
 * wording are fine in a long question. It must be at the end, name the right
 * person and entry, name nobody else, and fit no other question better.
 */
export function asksPrompt(transcript: string, p: Prompt, known: readonly string[]): boolean {
  const words = plainWords(transcript);
  // What comes before it, such as an explanation, does not count.
  const tail = words.slice(-(plainWords(p.text).length + 8));
  const said = new Set(tail.map((w) => NUMBERS[w] ?? w));
  const want = content(p.question);
  const verbatim = plainWords(p.question.replace(/\s+Choose all that apply[^.?]*[.?]?/i, ""));
  const named = p.names.every((n) => mentions(tail, n)) && !p.others.some((n) => mentions(tail, n));
  let at = -1;
  tail.forEach((_, i) => { if (verbatim.every((w, k) => tail[i + k] === w)) at = i; });
  if (at >= 0) {
    // Word for word. Only another question after it would leave the user with something else to answer.
    const rest = new Set(tail.slice(at + verbatim.length).map((w) => NUMBERS[w] ?? w));
    return named && !known.some((q) => q !== p.question && content(q).length > 0 && content(q).some((w) => !content(p.text).includes(w)) && share(content(q), rest) === 1);
  }
  const own = want.length ? share(want, said) : mentions(tail, p.question) ? 1 : 0;
  if (own < 0.85 || !named || subjects(tail) !== subjects(plainWords(p.text))) return false;
  const text = new Set(content(p.text));
  return !known.some((q) => {
    if (q === p.question) return false;
    const other = content(q);
    // Words of the other question that this one does not have at all.
    const extra = other.filter((w) => !text.has(w));
    return extra.length > 0 && share(other, said) === 1 && (own < 1 || other.length > want.length || extra.some((w) => said.has(w)));
  });
}

const FILLER = /\b(?:next question|next step|whenever (?:it|you)|let me (?:think|check|see)|one moment|read (?:whatever|what)|(?:don['’]?t|do not) have the|ready for the)\b/i;
/** A request for one missing part, in the model's own words: it must ask for something. */
export const asksForSomething = (transcript: string): boolean => !FILLER.test(transcript) && (transcript.includes("?") || /\b(?:please|could you|can you|tell me|say|spell|repeat)\b/i.test(transcript));

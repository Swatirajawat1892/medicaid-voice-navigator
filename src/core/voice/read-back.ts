import type { FieldView } from "../application/view";
import { normalizeWords } from "../harness/confirmation-evidence";
import { spellOut } from "../harness/name-evidence";
import { matchChoices } from "./grounding";
import { readAmounts, readDates, readDigits, readEmails } from "./speech";

/**
 * What the assistant says to check a value, and whether a reply really said
 * it. Both are deterministic: only a reply that contained the value counts as
 * a read-back, whatever the model claims.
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
  const subjects = ["you", "the contact person", "the household", "this person", "Person 1", ...names].sort((a, b) => b.length - a.length).map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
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
  field: Pick<FieldView, "dataType" | "question" | "choices">;
  display: string;
}

export function buildReadBack(field: FieldView, display: string, names: readonly string[], who: string | null): ReadBack {
  const value = speakable(field, display);
  let sentence: string;
  if (field.dataType === "boolean") {
    const s = statement(field.question, display === "Yes", names);
    sentence = s ? `I have: ${s}. Is that right?` : `For the question "${field.question.replace(/\?$/, "")}", I have ${display.toLowerCase()}. Is that right?`;
  } else if (field.spellBack) sentence = `I have ${who ? `${who}: ` : ""}${value}, spelled ${spellOut(display)}. Is that right?`;
  else if (field.dataType === "email") sentence = `I have ${value.replace("@", " at ").replace(/\./g, " dot ")}. Is that right?`;
  // "Husband" alone says nothing: repeat what it answers.
  else if (["text", "integer"].includes(field.dataType)) sentence = `${shortQuestion(field.question)} I have ${value}. Is that right?`;
  else sentence = `I have ${who ? `for ${who}: ` : ""}${value}. Is that right?`;
  return { sentence, field, display };
}

const letters = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const NEGATIVE = new Set(["no", "not", "dont", "doesnt", "didnt", "isnt", "arent", "wasnt", "werent", "wont", "hasnt", "havent", "never", "nobody"]);

/** Share of the words of `a` that occur in `b`. */
function overlap(a: string, b: string): number {
  const x = new Set(normalizeWords(a));
  const y = new Set(normalizeWords(b));
  return x.size === 0 ? 0 : [...x].filter((w) => y.has(w)).length / x.size;
}

/** Did this assistant reply say the value back? `transcript`: the provider's transcript of the reply. */
export function saysBack(transcript: string, r: ReadBack): boolean {
  const said = normalizeWords(transcript);
  // The question itself can name every choice: only what follows it counts.
  const q = shortQuestion(r.field.question);
  const at = r.field.dataType === "boolean" ? -1 : transcript.toLowerCase().lastIndexOf("i have");
  if (at > 0 && overlap(q, transcript.slice(0, at)) >= 0.5) return saysBack(transcript.slice(at), r);
  if (said.length === 0) return false;
  switch (r.field.dataType) {
    case "boolean": {
      // Same direction and recognizably the same statement. "Is that right?" alone is not a read-back.
      const core = r.sentence.replace(/Is that right\?$/, "");
      const negative = (w: string[]) => w.some((x) => NEGATIVE.has(x));
      return negative(normalizeWords(core)) === negative(said) && overlap(core.replace(/^I have:?/, ""), transcript) >= 0.6;
    }
    case "date": {
      const want = readDates(speakable(r.field, r.display))[0]?.iso ?? null;
      return want !== null && readDates(transcript).some((d) => d.iso === want);
    }
    case "money": case "integer": {
      const want = readAmounts(speakable(r.field, r.display))[0];
      return want !== undefined && readAmounts(transcript).includes(want);
    }
    case "phone": return readDigits(transcript).includes(readDigits(r.display));
    case "email": return readEmails(transcript).includes(r.display.toLowerCase()) || letters(transcript).includes(letters(r.display.replace("@", " at ").replace(/\./g, " dot ")));
    case "enum": case "multi_select": {
      // "Male or female?" names the value too, but asks instead of reading back.
      const shown = r.display.split("; ");
      const named = matchChoices(transcript, r.field.choices, {}).map((v) => r.field.choices.find((c) => c.value === v)!.label);
      return named.every((l) => shown.includes(l)) && shown.every((x) => overlap(x.replace(/\([^)]*\)/g, ""), transcript) >= 0.7);
    }
    case "record_refs": return r.display.split("; ").every((x) => overlap(x.replace(/\([^)]*\)/g, ""), transcript) >= 0.7);
    case "address": return overlap(r.display, transcript) >= 0.8;
    default: return letters(transcript).includes(letters(r.display));
  }
}

// Writes scripts/testing/scenarios/thirty.json: a whole application from the first question, about 28 minutes when spoken
// (docs/MODEL_BENCHMARKING.md). FREE: it runs the real application with a MOCKED provider and records what the caller says, what
// a model that makes no mistakes calls, and what must be confirmed. Run it again only when the form or the conversation changes;
// the file is the scenario, the same for every configuration. Usage: node --import tsx scripts/testing/thirty-generate.ts
import { writeFileSync } from "node:fs";
import type { FieldView } from "../../src/core/application/view";
import { simulatedCall } from "../../tests/context/simulated-call";
import { memoryApplication } from "../../tests/voice/talk";
import { confirmationPlan } from "../../forms/ohio-medicaid/2025-11/confirmation";

/** The household, SYNTHETIC: Maria applies for herself, her husband Daniel and her daughter Lucia. */
const PEOPLE: Record<string, { name: string; born: [string, string]; relation?: string; sex: string }> = {
  maria: { name: "Maria", born: ["March 14th, 1988.", "1988-03-14"], sex: "female" },
  daniel: { name: "Daniel", born: ["July 2nd, 1986.", "1986-07-02"], relation: "husband", sex: "male" },
  lucia: { name: "Lucia", born: ["November 20th, 2016.", "2016-11-20"], relation: "daughter", sex: "female" },
};
const YES = new Set(["parties.contact_is_person_1", "person.wants_health_coverage", "person.lives_with_person_1", "person.plans_to_file_taxes", "person.is_married", "person.files_jointly", "person.claims_dependents", "applicant.wants_email", "person.is_us_citizen_or_national"]);
/** Optional extras most people have nothing for: declined with "No." */
const NONE = new Set(["applicant.middle_name", "applicant.suffix", "applicant.other_phone", "applicant.preferred_language", "application.additional_programs", "person.middle_name", "person.suffix"]);
/** Said at these turns besides the answers: what people do in a real call. */
const EXTRAS: Record<number, string> = { 12: "What does that mean?", 30: "Sorry, can you repeat that?", 55: "Hold on, what was the question?" };
/**
 * The turns that fit into 28 minutes at the cautious 14 seconds a turn the scenario check assumes (the live `long` calls took
 * 11.6, which makes about 22 minutes). The call ends after a confirmation.
 */
const DENY_AT = 44, SKIP_AT = 66, CORRECT_AT = 92, MAX_TURNS = 106;

type Step = { say: string; model?: unknown[]; answer?: boolean; confirmed?: string[]; adds?: Record<string, unknown>; correct?: { pattern: string; value: string } };
const app = memoryApplication();
const t = await simulatedCall({ context: "bounded", plan: confirmationPlan, app });
const steps: Step[] = [], roles = new Map<string, string>(), proposed = new Set<string>();
let jobs = 0;
const roleOf = (recordId: string | null) => (recordId ? roles.get(recordId) ?? null : null);
const named = (f: FieldView) => `${roleOf(f.address.recordId) ? `${roleOf(f.address.recordId)}/` : ""}${f.address.fieldId}`;
const fields = () => { const v = app.view(); return [...v.sections.flatMap((s) => s.fields), ...v.sections.flatMap((s) => s.groups).flatMap((g) => g.records).flatMap((r) => r.fields)]; };
const pending = () => fields().filter((f) => f.pending).map((f) => `${named(f)}=${f.pending!.display}`);
const confirmedNow = () => new Map(fields().filter((f) => f.confirmed !== null).map((f) => [named(f), f.confirmed!]));
/** New records get the role of who or what they are. */
function bind(before: Set<string>): Record<string, unknown> {
  const adds: Record<string, unknown> = {};
  for (const g of app.view().sections.flatMap((s) => s.groups)) for (const r of g.records) {
    if (before.has(r.recordId) || roles.has(r.recordId)) continue;
    if (g.isPeople) {
      const first = r.fields.find((f) => f.address.fieldId === "person.first_name");
      const name = first?.pending?.display ?? first?.confirmed ?? null;
      const role = Object.entries(PEOPLE).find(([, p]) => p.name === name)?.[0] ?? (roles.size === 0 ? "maria" : `person${roles.size + 1}`);
      roles.set(r.recordId, role);
      adds[role] = name ? { group: g.groupId, field: "person.first_name", value: name } : { group: g.groupId };
    } else {
      const role = `${g.groupId}${++jobs}`;
      roles.set(r.recordId, role);
      adds[role] = { group: g.groupId, ...(r.parentId && roles.get(r.parentId) ? { parent: roles.get(r.parentId) } : {}) };
    }
  }
  return adds;
}
function answerFor(f: FieldView): { say: string; value: unknown } {
  const id = f.address.fieldId, p = PEOPLE[roleOf(f.address.recordId) ?? "maria"] ?? PEOPLE.maria!;
  if (NONE.has(id) && !f.required) return { say: "No.", value: "no" };
  if (id === "person.sex") return { say: `${p.sex === "male" ? "Male" : "Female"}.`, value: p.sex };
  switch (f.dataType) {
    case "boolean": return YES.has(id) ? { say: "Yes.", value: "yes" } : { say: "No.", value: "no" };
    case "person_name": return id.includes("first") ? { say: `${p.name}.`, value: p.name } : { say: "Example.", value: "Example" };
    case "date": return id.endsWith("date_of_birth") ? { say: p.born[0], value: p.born[1] } : { say: "January 15th, 2025.", value: "2025-01-15" };
    case "phone": return { say: "614 555 0142.", value: "6145550142" };
    case "email": return { say: "maria at example dot org.", value: "maria@example.org" };
    case "money": return { say: "1200 dollars before taxes.", value: "1200" };
    case "integer": return { say: "1.", value: "1" };
    case "address": return { say: "100 Sample Street, Columbus, Ohio 43004.", value: { line1: "100 Sample Street", city: "Columbus", state: "OH", zip: "43004" } };
    case "text": return id.endsWith("relationship_to_person_1") ? { say: `She is my ${p.relation ?? "daughter"}.`, value: p.relation ?? "daughter" } : id.endsWith("employer_name") ? { say: "Sample Bakery.", value: "Sample Bakery" } : id.endsWith("dependent_names") ? { say: "Lucia Example.", value: "Lucia Example" } : p.name === "Daniel" ? { say: "Maria Example.", value: "Maria Example" } : { say: "Daniel Example.", value: "Daniel Example" };
    default: {
      const c = f.choices.find((x) => !f.input.exclusive.includes(x.value) && x.label !== "Other") ?? f.choices[0]!;
      const label = c.label.replace(/\s*\([^)]*\)/g, "");
      return { say: `${label}.`, value: f.dataType === "enum" ? c.value : [c.value] };
    }
  }
}
/** The assistant says what it was told, a tool call is made where one is due, and every reply is heard to the end. */
async function settle(model: unknown[] | undefined) {
  const calls = [...(model ?? [])] as [string, unknown][];
  for (let i = 0; i < 6; i++) {
    const n = t.requests.length;
    if (t.last().toolChoice !== "none" && calls.length) {
      const [name, args] = calls.shift()!;
      await t.replies(null, { tool: [name, typeof args === "function" ? (args as (s: string) => unknown)(t.last().instructions) : args] });
    } else await t.replies(t.line());
    if (t.requests.length === n) return;
  }
}
const asked: string[] = [];
async function turn(step: Step, model?: unknown[]) {
  const c = t.conversation.step;
  asked.push("field" in c ? `${c.kind} ${named(c.field)}${c.field.required ? "" : " (optional)"}` : `${c.kind} ${"group" in c ? c.group.groupId : ""}`);
  const before = new Set(app.view().sections.flatMap((s) => s.groups).flatMap((g) => g.records).map((r) => r.recordId)), had = confirmedNow();
  await t.says(step.say);
  await settle(model ?? step.model);
  // What this turn really confirmed, and nothing else.
  if (step.confirmed) step.confirmed = [...confirmedNow()].filter(([k, v]) => had.get(k) !== v).map(([k, v]) => `${k}=${v}`);
  const adds = bind(before);
  if (Object.keys(adds).length) step.adds = adds;
  for (const x of pending()) proposed.add(x);
  steps.push(step);
}

await t.replies(t.line());
for (let n = 0; steps.length < MAX_TURNS || !steps.at(-1)?.confirmed?.length; n++) {
  const s = t.conversation.step;
  if (s.kind === "done") break;
  if (EXTRAS[steps.length]) { await turn({ say: EXTRAS[steps.length]! }); continue; }
  if (s.kind === "confirm" || s.kind === "review") {
    if (steps.length >= DENY_AT && !steps.some((x) => x.say === "No, that's not right.")) { await turn({ say: "No, that's not right." }); continue; }
    await turn({ say: "Yes, that's correct.", confirmed: [] });
    continue;
  }
  if (s.kind === "answer") {
    const f = s.field;
    if (steps.length >= SKIP_AT && !steps.some((x) => x.say === "Skip that for now, please.") && !f.required) { await turn({ say: "Skip that for now, please.", model: [["defer_question", { as: "later" }]] }); continue; }
    if (steps.length >= CORRECT_AT && !steps.some((x) => x.correct)) {
      const pattern = "- (\\S+\\/person\\.date_of_birth): [^\\n]*\\[the user";
      const maria = [...roles].find(([, r]) => r === "maria")?.[0];
      if (maria && fields().find((x) => x.address.recordId === maria && x.address.fieldId === "person.date_of_birth")?.confirmed) {
        await turn({ say: "I need to change my date of birth. It's March 15th, 1988.", correct: { pattern, value: "1988-03-15" } }, [["correct_answer", (i: string) => ({ question: new RegExp(pattern).exec(i)?.[1], value: "1988-03-15" })]]);
        continue;
      }
    }
    const a = answerFor(f);
    await turn({ say: a.say, model: [["propose_answer", { value: a.value }]] });
    continue;
  }
  // Lists: Maria first, then Daniel and Lucia, one job at Sample Bakery for Maria, nothing else.
  const g = s.group;
  if (g.isPeople) {
    const listed = g.records.length;
    if (s.kind === "add" && s.yesAdds) { await turn({ say: "Yes.", answer: true }); continue; }
    const next = Object.values(PEOPLE)[listed];
    if (next) { await turn({ say: listed === 0 ? `${next.name}.` : `Yes, my ${next.relation} ${next.name}.`, model: [["add_record", { list: g.groupId, name: next.name, ...(next.relation ? { relationship: next.relation } : {}) }]] }); continue; }
    await turn({ say: "No, that's everyone.", model: [["complete_collection", { list: g.groupId }]] });
    continue;
  }
  if (g.groupId === "employment" && g.records.length === 0) { await turn({ say: s.kind === "add" && s.yesAdds ? "Yes." : "Maria.", model: [["add_record", { list: g.groupId, person: "Maria" }]] }); continue; }
  await turn(s.kind === "add" ? { say: "Skip that for now, please.", model: [["defer_question", { as: "later" }]] } : { say: "No, that's everything.", model: [["complete_collection", { list: g.groupId }]] });
}
// Function calls cannot be stored: the correction names its question by a pattern, like the other scenarios.
const out = { generated: "scripts/testing/thirty-generate.ts", turns: steps.length, steps: steps.map((s) => ({ ...s, model: s.correct ? undefined : s.model })), pending: [...proposed] };
writeFileSync(new URL("./scenarios/thirty.json", import.meta.url), `${JSON.stringify(out, null, 1)}\n`);
if (process.argv.includes("--show")) steps.forEach((x, i) => console.log(`${String(i).padStart(3)} ${asked[i]!.padEnd(60)} ${x.say}`));
console.log(`thirty: ${steps.length} turns, ${steps.filter((s) => s.confirmed).length} confirmations, ${new Set(steps.map((s) => s.say)).size} different sentences; roles ${[...new Set(roles.values())].join(", ")}`);

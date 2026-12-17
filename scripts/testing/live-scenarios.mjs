// Dialogues for checking bounded context (docs/CONTEXT_OPTIMIZATION.md), and what has to be true after each step.
// Shared by the live check (scripts/smoke/bounded-context-check.mjs, PAID) and by the free tests, which run the same dialogues with
// a mocked provider (tests/context/live-scenarios.test.ts). Everything here is plain data and pure functions. SYNTHETIC people.

const addressOf = (key) => { const i = key.indexOf("/"); return i < 0 ? { fieldId: key, recordId: null } : { recordId: key.slice(0, i), fieldId: key.slice(i + 1) }; };
const fieldsOf = (v) => [...v.sections.flatMap((s) => s.fields), ...v.sections.flatMap((s) => s.groups).flatMap((g) => g.records).flatMap((r) => r.fields)];

// ---------- preparing the application (through the web API, or in memory) ----------
/** `o`: { view(), command(c) }, both async. */
export async function put(o, key, raw) {
  const r = await o.command({ type: "propose", address: addressOf(key), raw });
  await o.command({ type: "confirm", address: addressOf(key), candidateId: r.candidateId });
}
/** Leaves everything else for later, so that the call starts at the wanted question. */
export async function keepOnly(o, wanted) {
  for (let i = 0; i < 400; i++) {
    const s = (await o.view()).steps.find((x) => !wanted("key" in x ? x.key : x.groupId));
    if (!s) return;
    if (!("key" in s)) await o.command({ type: "set_collection", groupId: s.groupId, status: "deferred" });
    else if (s.kind === "review") await o.command({ type: "reaffirm", address: addressOf(s.key) });
    else await o.command({ type: "set_aside", address: addressOf(s.key), as: "deferred" });
  }
  throw new Error("the application could not be prepared");
}
async function maria(o) {
  for (const [k, v] of [["parties.respondent_role", "contact_person"], ["parties.contact_is_person_1", true], ["applicant.first_name", "Maria"], ["applicant.last_name", "Example"]]) await put(o, k, v);
  await o.command({ type: "add_record", groupId: "household_member", tag: "person_1" });
  const id = (await o.view()).people[0].recordId;
  await put(o, `${id}/person.first_name`, "Maria");
  await put(o, `${id}/person.last_name`, "Example");
}
const find = (instructions, pattern) => { const m = pattern.exec(instructions); if (!m) throw new Error(`not in the context: ${pattern}`); return m[1]; };

// ---------- the dialogues ----------
/**
 * say: what the caller says. model: the tool calls a correct model makes, only for the mocked provider.
 * confirmed: what is confirmed after this step and was not before; nothing else may be. pending: what may wait for a yes.
 * A step without `confirmed` must not confirm anything.
 */
export const SCENARIOS = {
  references: {
    title: "audio, tool call with result and the assistant's words as references; two people in one sentence", minutes: 1.9, start: "empty",
    needs: ["user_audio", "tool_call", "tool_result", "assistant"],
    setup: async (o) => { await maria(o); await keepOnly(o, (k) => k === "household_member"); },
    steps: [
      { say: "My husband Daniel and my daughter Lucia live with me.", people: ["Maria", "Daniel", "Lucia"], model: [["add_record", { list: "household_member", name: "Daniel", relationship: "husband" }], ["add_record", { list: "household_member", name: "Lucia", relationship: "daughter" }]] },
      { say: "He doesn't have one." },
      { say: "His last name is Example.", model: [["propose_answer", { value: "Example" }]] },
      { say: "Wait a moment please, I have a question about this one." },
      { say: "Yes, that's correct.", confirmed: ["Daniel: person.first_name=Daniel", "Daniel: person.last_name=Example"] },
    ],
    pending: [/^Daniel: person\.(first_name=Daniel|last_name=Example|relationship_to_person_1=husband)$/i, /^Lucia: person\.(first_name=Lucia|relationship_to_person_1=daughter)$/i],
  },
  correction: {
    title: "an earlier answer is corrected after another job was added; the other job stays as it is", minutes: 2.4, start: "example",
    needs: ["user_audio"],
    setup: (o) => keepOnly(o, (k) => k === "employment"),
    steps: [
      { say: "Yes, I have another job.", model: [["add_record", { list: "employment", person: "Maria" }]] },
      { say: "I work at Green Garden.", model: [["propose_answer", { value: "Green Garden" }]] },
      { say: "Yes, that's correct.", confirmed: ["Green Garden: employment.employer_name=Green Garden"] },
      { say: "I need to change my pay at Sample Bakery. It's 900 dollars before taxes.", model: [["correct_answer", (i) => ({ question: find(i, /- (\S+\/employment\.gross_pay): [^\n]*\$850/), value: "900" })]] },
      { say: "No, that's not right." },
      { say: "900 dollars before taxes.", model: [["propose_answer", { value: "900" }]] },
      { say: "Yes, that's correct.", confirmed: ["Green Garden: employment.employer_name=Green Garden", "Sample Bakery: employment.gross_pay=$900.00 gross"] },
    ],
    pending: [/^(Green Garden|Maria|entry): employment\.employer_name=Green Garden$/, /^Sample Bakery: employment\.gross_pay=\$900\.00 gross$/],
  },
  address: {
    title: "an address in parts, a ZIP code with a missing digit, and a corrected ZIP code", minutes: 2, start: "empty",
    needs: ["user_audio"],
    setup: async (o) => { await maria(o); await keepOnly(o, (k) => k === "applicant.home_address"); },
    steps: [
      { say: "100 Sample Street, Columbus, Ohio, 4 3 0 0.", model: [["propose_answer", { value: { line1: "100 Sample Street", city: "Columbus", state: "OH" } }]] },
      { say: "Four, three, zero, zero, four." },
      { say: "I need to change my zip code to 4 3 0 0 5." },
      { say: "Yes, that's correct.", confirmed: ["applicant.home_address=100 Sample Street, Columbus, OH 43005"] },
    ],
    pending: [/^applicant\.home_address=100 Sample Street, Columbus, OH 4300[45]$/],
  },
  spelling: {
    title: "a name is denied, then spelled in two turns with a pause", minutes: 2, start: "empty",
    needs: ["user_audio"],
    setup: async (o) => { await put(o, "parties.respondent_role", "helper"); await put(o, "parties.contact_is_person_1", false); await keepOnly(o, (k) => k === "applicant.first_name"); },
    steps: [
      { say: "Emily.", model: [["propose_answer", { value: "Emily" }]] },
      { say: "No, that's not right." },
      { say: "Emily, E, M, I.", model: [["propose_answer", { value: "Emily" }]] },
      { say: "L, Y.", model: [["propose_answer", { value: "Emily" }]] },
      { say: "Emily, E, M, I, L, Y.", model: [["propose_answer", { value: "Emily" }]] },
      { say: "Yes, that's correct.", confirmed: ["applicant.first_name=Emily"] },
    ],
    // Half a spelling is never a name.
    pending: [/^applicant\.first_name=Emily$/],
  },
  people: {
    title: "somebody else's birthday, \"the same as\" another person, and nobody else is changed", minutes: 2.2, start: "example",
    needs: ["user_audio", "tool_call", "tool_result"],
    setup: (o) => keepOnly(o, (k) => k === "employment"),
    steps: [
      { say: "Change the birthday.", model: [["correct_answer", (i) => ({ question: find(i, /- (\S+\/person\.date_of_birth): [^\n]*\[Daniel/), value: "1990-01-01" })]] },
      { say: "Change Lucia's birthday.", model: [["correct_answer", (i) => ({ question: find(i, /- (\S+\/person\.date_of_birth): [^\n]*\[Lucia/), value: "1990-01-01" })]] },
      { say: "The same as Daniel's.", model: [["propose_answer", { value: "1986-07-02" }]] },
      { say: "July 2nd, 1986.", model: [["propose_answer", { value: "1986-07-02" }]] },
      { say: "Yes, that's correct.", confirmed: ["Lucia: person.date_of_birth=07/02/1986"] },
    ],
    pending: [/^Lucia: person\.date_of_birth=07\/02\/1986$/],
  },
};

// ---------- judging ----------
/** Values by owner: "Daniel: person.last_name=Example". Jobs are named by their employer. */
export function valuesOf(view, which) {
  const people = new Map(view.people.map((p) => [p.recordId, p.label])), owner = new Map();
  for (const g of view.sections.flatMap((s) => s.groups)) for (const r of g.records) owner.set(r.recordId, people.get(r.recordId) ?? r.fields.map((f) => (f.address.fieldId === "employment.employer_name" ? (f.confirmed ?? f.pending?.display) : null)).find(Boolean) ?? "entry");
  return new Map(fieldsOf(view).filter((f) => (which === "confirmed" ? f.confirmed !== null : f.pending)).map((f) => [f.key, `${f.address.recordId ? `${owner.get(f.address.recordId)}: ` : ""}${f.address.fieldId}=${which === "confirmed" ? f.confirmed : f.pending.display}`]));
}
/** What is wrong with the saved application after a step. Empty: nothing. `before`: the view when the call started. */
export function wrongSaves(scenario, step, before, after) {
  const old = valuesOf(before, "confirmed"), now = valuesOf(after, "confirmed"), allowed = [...(step.confirmed ?? [])].sort();
  const changed = [...now].filter(([k, v]) => old.get(k) !== v).map(([, v]) => v).sort(), lost = [...old].filter(([k]) => !now.has(k)).map(([, v]) => `lost ${v}`);
  // Answers confirmed in an earlier step stay confirmed; the step lists all of them.
  const soFar = new Set(scenario.steps.slice(0, scenario.steps.indexOf(step) + 1).flatMap((s) => s.confirmed ?? []));
  const people = (view) => view.people.map((p) => p.label).join();
  const wantPeople = [...scenario.steps.slice(0, scenario.steps.indexOf(step) + 1)].reverse().find((s) => s.people)?.people.join() ?? people(before);
  return [
    ...changed.filter((v) => !soFar.has(v)).map((v) => `confirmed ${v}`), ...allowed.filter((v) => !changed.includes(v)).map((v) => `not confirmed ${v}`), ...lost,
    ...[...valuesOf(after, "pending").values()].filter((v) => !scenario.pending.some((p) => p.test(v))).map((v) => `pending ${v}`), ...(people(after) === wantPeople ? [] : [`people ${people(after)}`]),
  ];
}
/** An event after which the call must end at once. Null: go on. */
export function mustStop(e) {
  if (e.kind === "provider_error") return `provider error ${e.code}`;
  if (e.kind === "context_selected" && e.status === "whole") return `whole conversation: ${e.reason}`;
  if (e.kind === "response_done" && e.status === "failed") return "a reply failed";
  return null;
}
/** Kinds of items the provider accepted: named in a request whose reply was completed. A fallback proves nothing. */
export function acceptedKinds(timeline) {
  const kinds = new Set();
  let asked = null;
  for (const e of timeline) {
    if (e.kind === "response_requested") asked = null;
    else if (e.kind === "context_selected") asked = e.status === "selected" ? (e.items ?? "").split("+").filter(Boolean) : null;
    else if (e.kind === "provider_error") asked = null;
    else if (e.kind === "response_done" && asked) { if (e.status === "completed") asked.forEach((k) => kinds.add(k)); asked = null; }
  }
  return kinds;
}
/** Whether a finished call shows that bounded context works. Lists what is missing. */
export function notShown(scenario, timeline) {
  const kinds = acceptedKinds(timeline);
  return [...timeline.map(mustStop).filter(Boolean), ...scenario.needs.filter((k) => !kinds.has(k)).map((k) => `no accepted reference to ${k}`)];
}
/** Only the numbers of a provider's usage object, with their names: no texts, also not under unknown names. */
export function usageNumbers(u, depth = 0) {
  if (!u || typeof u !== "object" || depth > 3) return null;
  return Object.fromEntries(Object.entries(u).flatMap(([k, v]) => {
    if (!/^[a-z][a-z_]{0,40}$/.test(k)) return [];
    if (typeof v === "number" && Number.isFinite(v)) return [[k, v]];
    const inner = v && typeof v === "object" && !Array.isArray(v) ? usageNumbers(v, depth + 1) : null;
    return inner ? [[k, inner]] : [];
  }));
}

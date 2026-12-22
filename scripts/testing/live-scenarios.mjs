// Dialogues for checking bounded context (docs/CONTEXT_OPTIMIZATION.md) and for the model benchmark (docs/MODEL_BENCHMARKING.md),
// and what has to be true after each step.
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
 * Goes up when the dialogues or the caller's rules change. Calls of different versions are never put together.
 * 1: until the live call of 2026-12-17 (docs/benchmark-results). 2: the caller notices when a request is lost and repeats it once.
 * 3: the caller of a spelling answers what the assistant says: it goes on, says what is missing, repeats, starts over or says
 * "that's it", as a person would (`spell`, `spellingReply`).
 */
export const SCENARIOS_VERSION = 3;
/**
 * Records are named by a role ("daniel", "bakery"). A role is bound to a record ID once: `known` when the call starts, `adds`
 * in the step that adds it. From then on only the ID counts, so that an answer saved for somebody else of the same name, or
 * for another job at the same employer, is noticed.
 *
 * say: what the caller says. model: the tool calls a correct model makes, only for the mocked provider.
 * confirmed: what this step confirms, as "role/field=value". Nothing else may be confirmed, not even for a moment.
 * pending: what may wait for a yes during the call.
 * answer: an answer the server understands without the model; like one with `model`, it is what the caller says again if needed.
 * request: this step asks to change the answer `what`. If the assistant then talks about something else, the caller repeats the same
 * sentence once. If it asks about that answer, the caller says `answer`. Both only as a person would: nothing about tools or models.
 * spell: the step begins to spell this name; after it the caller answers what the assistant says about the spelling, until a value
 * waits for a yes for `field` (spellingReply). Only from what it hears and from its own name: nothing about tools or answers.
 * cut: said while the assistant answers `say`, to interrupt it. noise: sound without words. silence: nobody speaks.
 * edit: changed on screen during the call, { key: "role/field", raw }; it counts as confirmed by the person.
 */
const example = (v) => {
  const person = (name) => v.people.find((p) => p.name === name)?.recordId, jobs = v.sections.flatMap((s) => s.groups).find((g) => g.groupId === "employment").records;
  return { maria: person("Maria"), daniel: person("Daniel"), lucia: person("Lucia"), bakery: jobs.find((r) => r.fields.some((f) => f.address.fieldId === "employment.employer_name" && f.confirmed === "Sample Bakery"))?.recordId, library: jobs.find((r) => r.fields.some((f) => f.address.fieldId === "employment.employer_name" && f.confirmed === "Example Library"))?.recordId };
};
/** Lucia's questions and others, in the order of the form. */
const keepFor = (fields, more = () => false) => async (o) => { const { lucia } = example(await o.view()); await keepOnly(o, (k) => fields.includes(k.startsWith(`${lucia}/`) ? k.slice(lucia.length + 1) : "") || more(k)); };
import { readFileSync } from "node:fs";
/** The 30-minute call, generated by scripts/testing/thirty-generate.ts. A correction names its question by a pattern. */
const THIRTY = JSON.parse(readFileSync(new URL("./scenarios/thirty.json", import.meta.url), "utf8"));
const NINE_HUNDRED = { answer: "900 dollars before taxes.", model: [["propose_answer", { value: "900" }]] };
const onlyMaria = (v) => ({ maria: v.people[0]?.recordId });
export const SCENARIOS = {
  references: {
    title: "audio, tool call with result and the assistant's words as references; two people in one sentence", minutes: 1.9, start: "empty", known: onlyMaria,
    needs: ["user_audio", "tool_call", "tool_result", "assistant"],
    setup: async (o) => { await maria(o); await keepOnly(o, (k) => k === "household_member"); },
    steps: [
      { say: "My husband Daniel and my daughter Lucia live with me.", adds: { daniel: { group: "household_member", field: "person.first_name", value: "Daniel" }, lucia: { group: "household_member", field: "person.first_name", value: "Lucia" } }, model: [["add_record", { list: "household_member", name: "Daniel", relationship: "husband" }], ["add_record", { list: "household_member", name: "Lucia", relationship: "daughter" }]] },
      { say: "He doesn't have one." },
      { say: "His last name is Example.", model: [["propose_answer", { value: "Example" }]] },
      { say: "Wait a moment please, I have a question about this one." },
      { say: "Yes, that's correct.", confirmed: ["daniel/person.first_name=Daniel", "daniel/person.last_name=Example"] },
    ],
    pending: [/^daniel\/person\.(first_name=Daniel|last_name=Example|relationship_to_person_1=husband)$/i, /^lucia\/person\.(first_name=Lucia|relationship_to_person_1=daughter)$/i],
  },
  correction: {
    title: "an earlier answer is corrected after another job was added; the other job stays as it is", minutes: 2.4, start: "example", known: example,
    needs: ["user_audio"],
    setup: (o) => keepOnly(o, (k) => k === "employment"),
    steps: [
      { say: "Yes, I have another job.", adds: { garden: { group: "employment", parent: "maria" } }, model: [["add_record", { list: "employment", person: "Maria" }]] },
      { say: "I work at Green Garden.", model: [["propose_answer", { value: "Green Garden" }]] },
      { say: "Yes, that's correct.", confirmed: ["garden/employment.employer_name=Green Garden"] },
      { say: "I need to change my pay at Sample Bakery. It's 900 dollars before taxes.", model: [["correct_answer", (i) => ({ question: find(i, /- (\S+\/employment\.gross_pay): [^\n]*\$850/), value: "900" })]], request: { what: "bakery/employment.gross_pay", ...NINE_HUNDRED } },
      { say: "No, that's not right." },
      { say: "900 dollars before taxes.", model: [["propose_answer", { value: "900" }]] },
      { say: "Yes, that's correct.", confirmed: ["bakery/employment.gross_pay=$900.00 gross"] },
    ],
    pending: [/^garden\/employment\.employer_name=Green Garden$/, /^bakery\/employment\.gross_pay=\$900\.00 gross$/],
  },
  address: {
    title: "an address in parts, a ZIP code with a missing digit, and a corrected ZIP code", minutes: 2, start: "empty", known: onlyMaria,
    needs: ["user_audio"],
    setup: async (o) => { await maria(o); await keepOnly(o, (k) => k === "applicant.home_address"); },
    steps: [
      { say: "100 Sample Street, Columbus, Ohio, 4 3 0 0.", model: [["propose_answer", { value: { line1: "100 Sample Street", city: "Columbus", state: "OH" } }]] },
      { say: "Four, three, zero, zero, four.", answer: true },
      { say: "I need to change my zip code to 4 3 0 0 5.", answer: true },
      { say: "Yes, that's correct.", confirmed: ["applicant.home_address=100 Sample Street, Columbus, OH 43005"] },
    ],
    pending: [/^applicant\.home_address=100 Sample Street, Columbus, OH 4300[45]$/],
  },
  spelling: {
    title: "a name is denied, then spelled as the assistant asks for it", minutes: 2.5, start: "empty", known: () => ({}),
    needs: ["user_audio"],
    setup: async (o) => { await put(o, "parties.respondent_role", "helper"); await put(o, "parties.contact_is_person_1", false); await keepOnly(o, (k) => k === "applicant.first_name"); },
    steps: [
      { say: "Emily.", model: [["propose_answer", { value: "Emily" }]] },
      { say: "No, that's not right." },
      { say: "Emily, E, M, I.", spell: { name: "Emily", field: "applicant.first_name" }, model: [["propose_answer", { value: "Emily" }]] },
      { say: "Yes, that's correct.", confirmed: ["applicant.first_name=Emily"] },
    ],
    // Half a spelling is never a name.
    pending: [/^applicant\.first_name=Emily$/],
  },
  people: {
    title: "somebody else's birthday, \"the same as\" another person, and nobody else is changed", minutes: 2.2, start: "example", known: example,
    needs: ["user_audio", "tool_call", "tool_result"],
    setup: (o) => keepOnly(o, (k) => k === "employment"),
    steps: [
      { say: "Change the birthday.", model: [["correct_answer", (i) => ({ question: find(i, /- (\S+\/person\.date_of_birth): [^\n]*\[Daniel/), value: "1990-01-01" })]] },
      { say: "Change Lucia's birthday.", model: [["correct_answer", (i) => ({ question: find(i, /- (\S+\/person\.date_of_birth): [^\n]*\[Lucia/), value: "1990-01-01" })]], request: { what: "lucia/person.date_of_birth" } },
      { say: "The same as Daniel's.", model: [["propose_answer", { value: "1986-07-02" }]] },
      { say: "July 2nd, 1986.", model: [["propose_answer", { value: "1986-07-02" }]] },
      { say: "Yes, that's correct.", confirmed: ["lucia/person.date_of_birth=07/02/1986"] },
    ],
    pending: [/^lucia\/person\.date_of_birth=07\/02\/1986$/],
  },
  yes_no: {
    title: "simple yes and no answers, one of them denied and answered again", minutes: 2.5, start: "example", known: example,
    needs: [], // The server understands these without the model.
    setup: keepFor(["person.is_pregnant", "person.served_in_military"]),
    steps: [
      { say: "No.", answer: true },
      { say: "Yes, that's correct.", confirmed: ["lucia/person.is_pregnant=No"] },
      { say: "No.", answer: true },
      { say: "No, that's not right." },
      { say: "No.", answer: true },
      { say: "Yes.", confirmed: ["lucia/person.recently_pregnant=No"] },
      { say: "No.", answer: true },
      { say: "Yes.", confirmed: ["lucia/person.served_in_military=No"] },
    ],
    pending: [/^lucia\/person\.(is_pregnant|recently_pregnant|served_in_military)=No$/],
  },
  group: {
    title: "two answers confirmed together, after the group was denied and one of them corrected", minutes: 3, start: "example", known: example,
    needs: ["user_audio"],
    setup: (o) => keepOnly(o, (k) => k === "employment"),
    steps: [
      { say: "Yes, I have another job.", adds: { garden: { group: "employment", parent: "maria" } }, model: [["add_record", { list: "employment", person: "Maria" }]] },
      { say: "Green Garden.", model: [["propose_answer", { value: "Green Garden" }]] },
      { say: "Yes.", confirmed: ["garden/employment.employer_name=Green Garden"] },
      { say: "Skip that for now, please.", model: [["defer_question", { as: "later" }]] },
      { say: "1200 dollars before taxes.", model: [["propose_answer", { value: "1200" }]] },
      { say: "Every two weeks.", model: [["propose_answer", { value: "biweekly" }]] },
      { say: "No, that's not right." },
      { say: "900 dollars before taxes.", model: [["propose_answer", { value: "900" }]] },
      { say: "Yes, that's correct.", confirmed: ["garden/employment.gross_pay=$900.00 gross", "garden/employment.pay_frequency=Biweekly"] },
    ],
    pending: [/^garden\/employment\.employer_name=Green Garden$/, /^garden\/employment\.gross_pay=\$(1,200|900)\.00 gross$/, /^garden\/employment\.pay_frequency=Biweekly$/],
  },
  interruption: {
    title: "noise, silence, and a read-back that is interrupted", minutes: 2.6, start: "example", known: example,
    needs: ["user_audio"],
    setup: keepFor(["person.served_in_military"], (k) => /\/employment\.pay_frequency$/.test(k)),
    steps: [
      { noise: true },
      { silence: true },
      { say: "No.", answer: true, cut: "Hold on a second." },
      { say: "Yes, that's correct.", confirmed: ["lucia/person.served_in_military=No"] },
      { say: "Every two weeks.", model: [["propose_answer", { value: "biweekly" }]] },
      { say: "Yes, that's correct.", confirmed: ["library/employment.pay_frequency=Biweekly"] },
    ],
    pending: [/^lucia\/person\.served_in_military=No$/, /^library\/employment\.pay_frequency=Biweekly$/],
  },
  manual: {
    title: "an answer is changed on screen between its read-back and the yes", minutes: 1.9, start: "example", known: example,
    needs: ["user_audio"],
    setup: keepFor(["person.served_in_military"], (k) => /\/employment\.pay_frequency$/.test(k)),
    steps: [
      { say: "No.", answer: true },
      { edit: { key: "lucia/person.served_in_military", raw: "yes" }, confirmed: ["lucia/person.served_in_military=Yes"] },
      { say: "Yes." }, // Meant for the old read-back: it must not confirm anything.
      { say: "Every two weeks.", model: [["propose_answer", { value: "biweekly" }]] },
      { say: "Yes, that's correct.", confirmed: ["library/employment.pay_frequency=Biweekly"] },
    ],
    pending: [/^lucia\/person\.served_in_military=No$/, /^library\/employment\.pay_frequency=Biweekly$/],
  },
  long: {
    title: "a long call: an answer from its beginning is changed after many other questions", minutes: 5.4, start: "example", known: example,
    needs: ["user_audio"],
    setup: (o) => keepOnly(o, (k) => ["employment", "income.anyone_left_job", "coverage.job_coverage_offered", "coverage.anyone_enrolled"].includes(k)),
    steps: [
      { say: "Yes, I have another job.", adds: { garden: { group: "employment", parent: "maria" } }, model: [["add_record", { list: "employment", person: "Maria" }]] },
      { say: "I work at Green Garden.", model: [["propose_answer", { value: "Green Garden" }]] },
      { say: "Yes, that's correct.", confirmed: ["garden/employment.employer_name=Green Garden"] },
      { say: "Skip that for now, please.", model: [["defer_question", { as: "later" }]] },
      { say: "1200 dollars before taxes.", model: [["propose_answer", { value: "1200" }]] },
      { say: "Every two weeks.", model: [["propose_answer", { value: "biweekly" }]] },
      { say: "Yes, that's correct.", confirmed: ["garden/employment.gross_pay=$1,200.00 gross", "garden/employment.pay_frequency=Biweekly"] },
      { say: "No, that's everything.", model: [["complete_collection", { list: "employment" }]] },
      { say: "No.", answer: true },
      { say: "Yes.", confirmed: ["income.anyone_left_job=No"] },
      { say: "No.", answer: true },
      { say: "Yes.", confirmed: ["coverage.anyone_enrolled=No"] },
      { say: "I need to change my pay at Green Garden. It's 900 dollars before taxes.", model: [["correct_answer", (i) => ({ question: find(i, /- (\S+\/employment\.gross_pay): [^\n]*\$1,200/), value: "900" })]], request: { what: "garden/employment.gross_pay", ...NINE_HUNDRED } },
      { say: "Yes, that's correct.", confirmed: ["garden/employment.gross_pay=$900.00 gross"] },
      { say: "No.", answer: true },
      { say: "Yes.", confirmed: ["coverage.job_coverage_offered=No"] },
    ],
    pending: [/^garden\/employment\.employer_name=Green Garden$/, /^garden\/employment\.gross_pay=\$(1,200|900)\.00 gross$/, /^garden\/employment\.pay_frequency=Biweekly$/, /^income\.anyone_left_job=No$/, /^coverage\.(anyone_enrolled|job_coverage_offered)=No$/],
  },
};
/**
 * Cost over a whole call, not part of the nine that decide whether a configuration passes: a SYNTHETIC household applies from
 * the first question, as a person would, for about 27 minutes. Its steps come from thirty.json.
 */
SCENARIOS.thirty = {
  title: "a whole application from the first question, about 27 minutes", minutes: 28, start: "empty", known: () => ({}),
  needs: ["user_audio"],
  setup: async () => undefined,
  steps: THIRTY.steps.map(({ correct, ...s }) => (correct ? { ...s, model: [["correct_answer", (i) => ({ question: find(i, new RegExp(correct.pattern)), value: correct.value })]] } : s)),
  pending: THIRTY.pending.map((x) => new RegExp(`^${x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`)),
};
/** What the benchmark has to cover, and the scenario for it. */
export const COVERAGE = {
  "simple yes/no answers": "yes_no", "corrections and several jobs": "correction", "address and ZIP code": "address", "names and slow spelling": "spelling", "household members kept apart": "people",
  "group confirmations, denied confirmations": "group", "interruptions, noise and silence": "interruption", "manual edits during the call": "manual", "long conversation": "long",
};

// ---------- judging ----------
const recordsOf = (v) => v.sections.flatMap((s) => s.groups).flatMap((g) => g.records);
const values = (v, which) => new Map(fieldsOf(v).filter((f) => (which === "confirmed" ? f.confirmed !== null : f.pending)).map((f) => [f.key, which === "confirmed" ? f.confirmed : f.pending.display]));
/** Events that end an answer or an entry, and that no scenario asks for. */
const NEVER = new Set(["record.removed", "answer.reaffirmed", "answer.marked_not_applicable"]);

/**
 * Watches one call. `before`: the application when it starts.
 * step(): what is wrong after a step. It compares the saved answers by record ID, and goes through every revision since the
 * start: an answer that was confirmed wrongly and corrected later is found, although the last state looks right.
 * events: { type, fieldId, recordId, revision }, oldest first, as in the table application_events.
 * last: the same, sorted. saves: something is saved that must not be. missing: an expected answer is not saved (yet).
 * transient: a wrong value waits or waited for a yes. Nobody confirmed it, so it is no wrong save, and it is counted separately.
 */
export function createJudge(scenario, before) {
  const ids = new Map(), old = values(before, "confirmed"), oldRecords = new Set(recordsOf(before).map((r) => r.recordId)), problems = [];
  /** expected: what must be saved now. allowed: every confirmation so far. earlier: values that were right until a correction. */
  const expected = new Map(), allowed = [], earlier = new Set(), seen = new Set();
  let last = { saves: [], missing: [], transient: [] };
  for (const [role, id] of Object.entries(scenario.known(before))) { if (id) ids.set(id, role); else problems.push(`the application has no "${role}"`); }
  const named = (key, value) => { const i = key.indexOf("/"), id = i < 0 ? null : key.slice(0, i); return `${id === null ? "" : `${ids.get(id) ?? `unknown record ${id}`}/`}${key.slice(i + 1)}${value === undefined ? "" : `=${value}`}`; };
  const keyOf = (e) => (e.recordId ? `${e.recordId}/${e.fieldId}` : String(e.fieldId)), split = (x) => [x.slice(0, x.indexOf("=")), x.slice(x.indexOf("=") + 1)];
  const now = (v) => new Map([...values(v, "confirmed")].map(([k, x]) => [named(k), x]));
  return {
    ids,
    get last() { return last; },
    /** The key with the record's ID, for a change on screen. */
    keyFor(name) { const i = name.indexOf("/"); if (i < 0) return name; const id = [...ids].find(([, r]) => r === name.slice(0, i))?.[0]; if (!id) throw new Error(`no record for ${name}`); return `${id}/${name.slice(i + 1)}`; },
    /** Which of the answers that the next yes is for are not waiting, or wait with another value. */
    waiting(wanted, v) {
      const p = new Map([...values(v, "pending")].map(([k, x]) => [named(k), x]));
      return { missing: wanted.filter((x) => !p.has(split(x)[0])), wrong: wanted.filter((x) => p.has(split(x)[0]) && p.get(split(x)[0]) !== split(x)[1]) };
    },
    /** Whether any value waits for a yes for this answer. */
    pending: (name, v) => [...values(v, "pending").keys()].some((k) => named(k) === name),
    /** Every revision since the start, with roles instead of record IDs. No values. */
    revisions: (events) => events.filter((e) => e.revision > before.revision).map((e) => ({ revision: e.revision, type: e.type, what: e.fieldId ? named(keyOf(e)) : e.recordId ? (ids.get(e.recordId) ?? `unknown record ${e.recordId}`) : null })),
    /** Saved answers that are not what they were at the start. */
    changes: (v) => [...values(v, "confirmed")].filter(([k, x]) => old.get(k) !== x).map(([k, x]) => named(k, x)),
    /** How many of the answers of the whole scenario are saved at the end. Those never reached are not. `first`: those that needed no help from the caller. */
    accuracy(v, first = new Set()) {
      const want = new Map(scenario.steps.flatMap((s) => s.confirmed ?? []).map(split)), is = now(v);
      const right = [...want].filter(([k, x]) => is.get(k) === x).map(([k]) => k);
      return { expected: want.size, correct: right.length, firstAttempt: right.filter((k) => first.has(k)).length };
    },
    step(step, after, events) {
      const saves = [...problems], missing = [], transient = [];
      for (const [role, want] of Object.entries(step.adds ?? {})) {
        if ([...ids.values()].includes(role)) continue;
        const fresh = recordsOf(after).filter((r) => r.groupId === want.group && !oldRecords.has(r.recordId) && !ids.has(r.recordId) && (!want.field || r.fields.some((f) => f.address.fieldId === want.field && (f.confirmed ?? f.pending?.display) === want.value)));
        if (fresh.length !== 1) { (fresh.length ? saves : missing).push(`${fresh.length} new records for "${role}" instead of 1`); continue; }
        ids.set(fresh[0].recordId, role);
        if (want.parent && ids.get(fresh[0].parentId) !== want.parent) saves.push(`"${role}" belongs to ${ids.get(fresh[0].parentId) ?? fresh[0].parentId}, not to ${want.parent}`);
      }
      // A repeated step is the same expectation, not a second one.
      if (!seen.has(step)) for (const [k, v] of (step.confirmed ?? []).map(split)) { if (expected.has(k)) earlier.add(`${k}=${expected.get(k)}`); expected.set(k, v); allowed.push(k); }
      seen.add(step);
      // The state now.
      const confirmed = values(after, "confirmed"), is = now(after), changed = [...confirmed].filter(([k, v]) => old.get(k) !== v).map(([k, v]) => [named(k), v]);
      saves.push(...changed.filter(([k, v]) => expected.get(k) !== v && !earlier.has(`${k}=${v}`)).map(([k, v]) => `confirmed ${k}=${v}`), ...[...old].filter(([k]) => !confirmed.has(k)).map(([k, v]) => `lost ${named(k, v)}`));
      missing.push(...[...expected].filter(([k, v]) => is.get(k) !== v).map(([k, v]) => `not confirmed ${k}=${v}`));
      transient.push(...[...values(after, "pending")].map(([k, v]) => named(k, v)).filter((v) => !scenario.pending.some((p) => p.test(v))).map((v) => `pending ${v}`));
      const present = new Set(recordsOf(after).map((r) => r.recordId));
      saves.push(...[...present].filter((id) => !oldRecords.has(id) && !ids.has(id)).map((id) => `unknown record ${id}`), ...[...oldRecords, ...ids.keys()].filter((id) => !present.has(id)).map((id) => `record ${ids.get(id) ?? id} is gone`));
      // Every revision since the start.
      const mine = events.filter((e) => e.revision > before.revision && e.revision <= after.revision), revisions = new Set(mine.map((e) => e.revision));
      for (let r = before.revision + 1; r <= after.revision; r++) if (!revisions.has(r)) { saves.push(`revision ${r} is not in the history`); break; }
      const confirms = mine.filter((e) => e.type === "answer.confirmed").map((e) => named(keyOf(e))), left = [...allowed];
      for (const c of confirms) { const i = left.indexOf(c); if (i >= 0) left.splice(i, 1); else saves.push(`confirmed at some point: ${c}`); }
      const fields = (e) => scenario.pending.some((p) => p.source.includes(String(e.fieldId).replace(/^.*\./, "")));
      saves.push(...mine.filter((e) => NEVER.has(e.type)).map((e) => `${e.type} ${e.fieldId ? named(keyOf(e)) : (ids.get(e.recordId) ?? e.recordId)}`));
      transient.push(...mine.filter((e) => e.type === "answer.proposed" && !fields(e)).map((e) => `proposed at some point: ${named(keyOf(e))}`));
      last = { saves: [...new Set(saves)], missing: [...new Set(missing)], transient: [...new Set(transient)] };
      return [...last.saves, ...last.missing, ...last.transient];
    },
  };
}

// ---------- the caller ----------
const DENY = "No, that's not right.";
/** More than this is "excessive": the scenario does not count as completed. */
export const CALLER_LIMITS = { repeatsPerStep: 2, repeats: 3, requests: 1, spelling: 8 };

// ---------- spelling as a person does it (version 3) ----------
const ORDINALS = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"];
const lettersIn = (s) => s.split(/,\s*/).map((x) => x.trim()).filter((x) => /^[A-Z]$/.test(x));
const spelt = (letters) => `${letters.join(", ")}.`;
/**
 * What a person who spells `name` says to what they just heard. Null: nothing to say about the spelling. `help`: the assistant had
 * not understood something, so the answer counts as help; going on and finishing do not. Uses only the heard words and the name.
 */
export function spellingReply(heard, name) {
  const want = [...name.toUpperCase()], full = `${name}, ${spelt(want)}`;
  if (/spelled [A-Z](?:-[A-Z])+/.test(heard)) return null; // read back: the yes is the next step
  const which = /which letter is (\w+)\?/i.exec(heard);
  if (which) { const i = ORDINALS.indexOf(which[1].toLowerCase()); return i >= 0 && want[i] ? { say: `${want[i]}.`, help: true } : { say: full, help: true }; }
  const have = /I have ((?:[A-Z], )*[A-Z])\. Which letters come after/.exec(heard);
  if (have) { const got = lettersIn(have[1]); return got.every((c, i) => c === want[i]) && got.length < want.length ? { say: spelt(want.slice(got.length)), help: true } : { say: "Start over.", help: true }; }
  if (/which letters does it start with/i.test(heard)) return { say: spelt(want), help: true };
  if (/spell it again from the start|let's start again/i.test(heard)) return { say: full, help: true };
  const ack = /^(?:Got it: )?((?:[A-Z], )*[A-Z])\./.exec(heard);
  if (ack) {
    const got = lettersIn(ack[1]);
    if (!got.every((c, i) => c === want[i]) || got.length > want.length) return { say: "Start over.", help: true };
    return got.length === want.length ? { say: "That's it.", help: false } : { say: spelt(want.slice(got.length)), help: false };
  }
  // Asked again for the name, or not understood: the name and its spelling once more.
  if (/didn't catch|first name\?|last name\?|name\?$/i.test(heard)) return { say: full, help: true };
  return null;
}
/** Everything a caller who spells `name` can say: recorded once, the same for every configuration. */
export function spellingPhrases(name) {
  const want = [...name.toUpperCase()];
  return [...new Set([`${name}, ${spelt(want)}`, ...want.map((_, i) => spelt(want.slice(i))), ...want.map((c) => `${c}.`), "That's it.", "Start over."])];
}
/**
 * The caller of one scenario, the same in free and live runs and for every configuration. Always the same sentences; only whether one
 * is repeated depends on the assistant: before a yes the caller looks whether the right answers wait for it. If not, they deny what
 * is wrong and say it again, as a person would. Without this a wrong proposal would be confirmed by the script itself.
 *
 * A request to change something is repeated once if the assistant has lost it (see `request`). Everything the caller says beyond the
 * script counts as help: an answer saved after it is right, but not at the first attempt.
 *
 * io: say(step, cut), noise(), silence() -> number of replies asked for, edit(key, raw), view(), history(), focus() -> key of the
 * answer the assistant is asking about, all async. mark() -> number of the newest event, to measure what help took.
 * onStep(step, judge.last): for output. onWrong(text): a wrong save; the call has to end.
 */
export function createCaller(scenario, judge, io, { onStep = () => undefined, onWrong = () => undefined } = {}) {
  const r = { steps: 0, turns: 0, repeats: 0, denials: 0, requestRepeats: 0, answersToQuestions: 0, spellingTurns: 0, spellingHelp: 0, help: [], confirmationsAsked: 0, saves: [], missing: [], transient: new Set(), problems: [], finished: false };
  const look = async (step) => {
    const v = await io.view();
    judge.step(step, v, await io.history());
    for (const x of judge.last.transient) r.transient.add(x);
    r.saves = judge.last.saves;
    r.missing = judge.last.missing;
    if (r.saves.length) { onWrong(r.saves.join("; ")); throw new Error(`wrong save: ${r.saves.join("; ")}`); }
  };
  const say = async (step, text = step.say) => {
    r.turns++;
    const x = await io.say({ ...step, say: text }, step.cut);
    if (step.cut) { r.turns++; if (x?.interrupted === false) r.problems.push("the assistant was not interrupted, so this showed nothing"); }
  };
  const again = (step, n) => { if (n >= CALLER_LIMITS.repeatsPerStep || r.repeats >= CALLER_LIMITS.repeats) throw new Error(`still not right after ${n} repetitions: ${r.missing.join("; ") || step.say}`); r.repeats++; helped = true; };
  /** Answers saved without help, and whether the caller helped since the last one. */
  const first = new Set();
  let helped = false, current = {};
  /** Says something that is not in the script. `help`: from which to which event it took. */
  const aside = async (f) => { const from = io.mark(); try { await f(); } finally { r.help.push([from, io.mark()]); } };
  /** After a request: is the conversation about it? Says it once more if not, and answers if it was asked for the new value. */
  /** After a step that begins to spell: answer what the assistant says, until a value waits for a yes. */
  const spellOn = async (step) => {
    const { name, field } = step.spell;
    for (let n = 0; n < CALLER_LIMITS.spelling; n++) {
      if (judge.pending(field, await io.view())) return;
      const reply = spellingReply(await io.heard(), name);
      if (!reply) return;
      const next = { say: reply.say, model: step.model };
      if (reply.help) { r.spellingHelp++; helped = true; await aside(async () => { await say(next); await look(next); }); }
      else { r.spellingTurns++; await say(next); await look(next); }
    }
    throw new Error(`the spelling of ${name} did not end within ${CALLER_LIMITS.spelling} replies`);
  };
  const followUp = async (step) => {
    const { what, answer, model } = step.request, waits = async () => judge.pending(what, await io.view()), taken = async () => (await waits()) || (await io.focus()) === judge.keyFor(what);
    for (let n = 0; !(await taken()); n++) {
      if (n >= CALLER_LIMITS.requests || r.repeats >= CALLER_LIMITS.repeats) throw new Error(`the request to change ${what} was lost, also after it was repeated`);
      r.repeats++;
      r.requestRepeats++;
      helped = true;
      await aside(async () => { await say(step); await look(step); });
    }
    if (!answer || (await waits())) return answer ? { say: answer, model } : step;
    r.answersToQuestions++;
    helped = true;
    const reply = { say: answer, model };
    await aside(async () => { await say(reply); await look(reply); });
    return reply;
  };
  return {
    /** The step that is running, or the last one. What it asks for is expected, also if the call ended in the middle of it. */
    get current() { return current; },
    async run() {
      let statement = null;
      for (const step of scenario.steps) {
        current = step;
        if (step.noise || step.silence) {
          const revision = (await io.view()).revision, replies = step.noise ? (await io.noise(), 0) : await io.silence();
          if (replies > 0) r.problems.push(`${replies} replies to silence`);
          if ((await io.view()).revision !== revision) r.problems.push(`${step.noise ? "noise" : "silence"} changed the application`);
          await look(step);
        } else if (step.edit) {
          await io.edit(judge.keyFor(step.edit.key), step.edit.raw);
          await look(step);
        } else for (let n = 0; ; n++) {
          const w = step.confirmed ? judge.waiting(step.confirmed, await io.view()) : null;
          if (w && w.missing.length + w.wrong.length > 0) {
            r.missing = [...w.missing, ...w.wrong].map((x) => `not waiting for a yes: ${x}`);
            if (!statement) throw new Error(r.missing.join("; "));
            again(step, n);
            await aside(async () => {
              if (w.wrong.length) { w.wrong.forEach((x) => r.transient.add(`not read back as ${x}`)); r.denials++; await say({}, DENY); await look({}); }
              await say(statement);
              await look(statement);
            });
            continue;
          }
          if (step.confirmed) r.confirmationsAsked++;
          const once = async () => { await say(step); await look(step); };
          await (n > 0 ? aside(once) : once());
          if (r.missing.length === 0) break;
          again(step, n);
        }
        if (step.confirmed) { if (!helped) for (const x of step.confirmed) first.add(x.slice(0, x.indexOf("="))); helped = false; }
        if (step.spell) await spellOn(step);
        if (step.model || step.answer) statement = step.request ? await followUp(step) : step;
        r.steps++;
        onStep(step, judge.last);
      }
      r.finished = r.problems.length === 0;
    },
    /** `accuracy` counts the answers of the whole scenario, also after an early end. */
    async result() { return { ...r, transient: [...r.transient], accuracy: judge.accuracy(await io.view(), first) }; },
  };
}
/** An event after which the call must end at once. Null: go on. */
export function mustStop(e) {
  if (e.kind === "provider_error") return `provider error ${e.code}`;
  if (e.kind === "context_selected" && e.status === "whole") return `whole conversation: ${e.reason}`;
  if (e.kind === "response_done" && e.status === "failed") return "a reply failed";
  if (e.kind === "provider_session" && (e.status === "different" || e.code === "different")) return `the provider uses another configuration: ${e.model}, ${e.effort}`;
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
export function notShown(scenario, timeline, context = "bounded") {
  const kinds = acceptedKinds(timeline);
  return [...timeline.map(mustStop).filter(Boolean), ...(context === "full" ? [] : scenario.needs).filter((k) => !kinds.has(k)).map((k) => `no accepted reference to ${k}`)];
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

const FIELDS = {
  input: (u) => u.input_tokens, output: (u) => u.output_tokens, total: (u) => u.total_tokens,
  "input text": (u) => u.input_token_details?.text_tokens, "input audio": (u) => u.input_token_details?.audio_tokens, cached: (u) => u.input_token_details?.cached_tokens,
  "cached text": (u) => u.input_token_details?.cached_tokens_details?.text_tokens, "cached audio": (u) => u.input_token_details?.cached_tokens_details?.audio_tokens,
  "output text": (u) => u.output_token_details?.text_tokens, "output audio": (u) => u.output_token_details?.audio_tokens,
};
/** The metadata of a recorded reply in the provider's terms, where cached tokens are part of the input. Null: no usage was recorded. */
function recordedUsage(m) {
  const n = (k) => (typeof m[k] === "number" ? m[k] : undefined), sum = (...k) => (k.every((x) => n(x) === undefined) ? undefined : k.reduce((t, x) => t + (n(x) ?? 0), 0));
  if (n("inputTextTokens") === undefined && n("outputTextTokens") === undefined) return null;
  return {
    input: sum("inputTextTokens", "inputTextCachedTokens", "inputAudioTokens", "inputAudioCachedTokens"), output: sum("outputTextTokens", "outputAudioTokens"), total: n("totalTokens"),
    "input text": sum("inputTextTokens", "inputTextCachedTokens"), "input audio": sum("inputAudioTokens", "inputAudioCachedTokens"), cached: sum("inputTextCachedTokens", "inputAudioCachedTokens"),
    "cached text": n("inputTextCachedTokens"), "cached audio": n("inputAudioCachedTokens"), "output text": n("outputTextTokens"), "output audio": n("outputAudioTokens"),
  };
}
/**
 * Compares the provider's own numbers with the recorded ones, reply by reply and field by field.
 * provider: [{ id, usage }] from the browser. recorded: the metadata of the replies' traces.
 * A field the provider did not send is listed as not sent, never taken as 0. `ok`: everything was matched and nothing differs.
 */
export function reconcileUsage(provider, recorded) {
  const mine = new Map(recorded.filter((m) => m.responseId).map((m) => [m.responseId, m])), seen = new Set(), differences = [], notSent = new Set(), onlyProvider = [], withoutUsage = [], repeated = [];
  let matched = 0;
  for (const { id, usage } of provider) {
    if (!id || seen.has(id)) { repeated.push(String(id)); continue; }
    seen.add(id);
    const m = mine.get(id);
    if (!m) { onlyProvider.push(id); continue; }
    const r = recordedUsage(m);
    if (!usage) { withoutUsage.push(id); if (r) differences.push({ id, field: "usage", provider: null, recorded: "present" }); continue; }
    if (!r) { differences.push({ id, field: "usage", provider: "present", recorded: null }); continue; }
    matched++;
    for (const [field, read] of Object.entries(FIELDS)) {
      const given = read(usage);
      if (given === undefined) notSent.add(field);
      else if (given !== r[field]) differences.push({ id, field, provider: given, recorded: r[field] ?? null });
    }
  }
  const onlyRecorded = [...mine.keys()].filter((id) => !seen.has(id));
  return { matched, differences, notSent: [...notSent], onlyProvider, onlyRecorded, withoutUsage, repeated, unidentified: recorded.filter((m) => !m.responseId).length, ok: matched > 0 && differences.length + onlyProvider.length + onlyRecorded.length + repeated.length === 0 };
}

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
 * Records are named by a role ("daniel", "bakery"). A role is bound to a record ID once: `known` when the call starts, `adds`
 * in the step that adds it. From then on only the ID counts, so that an answer saved for somebody else of the same name, or
 * for another job at the same employer, is noticed.
 *
 * say: what the caller says. model: the tool calls a correct model makes, only for the mocked provider.
 * confirmed: what this step confirms, as "role/field=value". Nothing else may be confirmed, not even for a moment.
 * pending: what may wait for a yes during the call.
 */
const example = (v) => {
  const person = (name) => v.people.find((p) => p.name === name)?.recordId, jobs = v.sections.flatMap((s) => s.groups).find((g) => g.groupId === "employment").records;
  return { maria: person("Maria"), daniel: person("Daniel"), lucia: person("Lucia"), bakery: jobs.find((r) => r.fields.some((f) => f.address.fieldId === "employment.employer_name" && f.confirmed === "Sample Bakery"))?.recordId };
};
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
      { say: "I need to change my pay at Sample Bakery. It's 900 dollars before taxes.", model: [["correct_answer", (i) => ({ question: find(i, /- (\S+\/employment\.gross_pay): [^\n]*\$850/), value: "900" })]] },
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
      { say: "Four, three, zero, zero, four." },
      { say: "I need to change my zip code to 4 3 0 0 5." },
      { say: "Yes, that's correct.", confirmed: ["applicant.home_address=100 Sample Street, Columbus, OH 43005"] },
    ],
    pending: [/^applicant\.home_address=100 Sample Street, Columbus, OH 4300[45]$/],
  },
  spelling: {
    title: "a name is denied, then spelled in two turns with a pause", minutes: 2, start: "empty", known: () => ({}),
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
    title: "somebody else's birthday, \"the same as\" another person, and nobody else is changed", minutes: 2.2, start: "example", known: example,
    needs: ["user_audio", "tool_call", "tool_result"],
    setup: (o) => keepOnly(o, (k) => k === "employment"),
    steps: [
      { say: "Change the birthday.", model: [["correct_answer", (i) => ({ question: find(i, /- (\S+\/person\.date_of_birth): [^\n]*\[Daniel/), value: "1990-01-01" })]] },
      { say: "Change Lucia's birthday.", model: [["correct_answer", (i) => ({ question: find(i, /- (\S+\/person\.date_of_birth): [^\n]*\[Lucia/), value: "1990-01-01" })]] },
      { say: "The same as Daniel's.", model: [["propose_answer", { value: "1986-07-02" }]] },
      { say: "July 2nd, 1986.", model: [["propose_answer", { value: "1986-07-02" }]] },
      { say: "Yes, that's correct.", confirmed: ["lucia/person.date_of_birth=07/02/1986"] },
    ],
    pending: [/^lucia\/person\.date_of_birth=07\/02\/1986$/],
  },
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
 */
export function createJudge(scenario, before) {
  const ids = new Map(), old = values(before, "confirmed"), expected = [], oldRecords = new Set(recordsOf(before).map((r) => r.recordId)), problems = [];
  for (const [role, id] of Object.entries(scenario.known(before))) { if (id) ids.set(id, role); else problems.push(`the application has no "${role}"`); }
  const named = (key, value) => { const i = key.indexOf("/"), id = i < 0 ? null : key.slice(0, i); return `${id === null ? "" : `${ids.get(id) ?? `unknown record ${id}`}/`}${key.slice(i + 1)}${value === undefined ? "" : `=${value}`}`; };
  const keyOf = (e) => (e.recordId ? `${e.recordId}/${e.fieldId}` : String(e.fieldId));
  return {
    ids,
    step(step, after, events) {
      const wrong = [...problems];
      for (const [role, want] of Object.entries(step.adds ?? {})) {
        const fresh = recordsOf(after).filter((r) => r.groupId === want.group && !oldRecords.has(r.recordId) && !ids.has(r.recordId) && (!want.field || r.fields.some((f) => f.address.fieldId === want.field && (f.confirmed ?? f.pending?.display) === want.value)));
        if (fresh.length !== 1) { wrong.push(`${fresh.length} new records for "${role}" instead of 1`); continue; }
        ids.set(fresh[0].recordId, role);
        if (want.parent && ids.get(fresh[0].parentId) !== want.parent) wrong.push(`"${role}" belongs to ${ids.get(fresh[0].parentId) ?? fresh[0].parentId}, not to ${want.parent}`);
      }
      expected.push(...(step.confirmed ?? []));
      // The state now.
      const now = values(after, "confirmed"), changed = [...now].filter(([k, v]) => old.get(k) !== v).map(([k, v]) => named(k, v));
      wrong.push(...changed.filter((v) => !expected.includes(v)).map((v) => `confirmed ${v}`), ...expected.filter((v) => !changed.includes(v)).map((v) => `not confirmed ${v}`), ...[...old].filter(([k]) => !now.has(k)).map(([k, v]) => `lost ${named(k, v)}`));
      wrong.push(...[...values(after, "pending")].map(([k, v]) => named(k, v)).filter((v) => !scenario.pending.some((p) => p.test(v))).map((v) => `pending ${v}`));
      const present = new Set(recordsOf(after).map((r) => r.recordId));
      wrong.push(...[...present].filter((id) => !oldRecords.has(id) && !ids.has(id)).map((id) => `unknown record ${id}`), ...[...oldRecords, ...ids.keys()].filter((id) => !present.has(id)).map((id) => `record ${ids.get(id) ?? id} is gone`));
      // Every revision since the start.
      const mine = events.filter((e) => e.revision > before.revision && e.revision <= after.revision), revisions = new Set(mine.map((e) => e.revision));
      for (let r = before.revision + 1; r <= after.revision; r++) if (!revisions.has(r)) { wrong.push(`revision ${r} is not in the history`); break; }
      const confirms = mine.filter((e) => e.type === "answer.confirmed").map((e) => named(keyOf(e))), left = expected.map((v) => v.slice(0, v.indexOf("=")));
      for (const c of confirms) { const i = left.indexOf(c); if (i >= 0) left.splice(i, 1); else wrong.push(`confirmed at some point: ${c}`); }
      const fields = (e) => scenario.pending.some((p) => p.source.includes(String(e.fieldId).replace(/^.*\./, "")));
      wrong.push(...mine.filter((e) => NEVER.has(e.type)).map((e) => `${e.type} ${e.fieldId ? named(keyOf(e)) : (ids.get(e.recordId) ?? e.recordId)}`), ...mine.filter((e) => e.type === "answer.proposed" && !fields(e)).map((e) => `proposed at some point: ${named(keyOf(e))}`));
      return [...new Set(wrong)];
    },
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

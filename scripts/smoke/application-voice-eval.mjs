// TASK-003D end-to-end evaluation: voice on a saved application.
// REAL: Chrome, WebRTC, OpenAI Realtime, transcription, the Mastra voice server, PostgreSQL (TEST database).
// SYNTHETIC: the caller. Fictional people, TTS speech and generated noise through a fake microphone.
// This is not a human-speech test and says nothing about real microphones or accents.
//
// The caller waits for the assistant to finish, looks at which question is being asked, and answers it.
// Every check reads the saved application back through the web API.
// Needs: npm run build:web, npm run db:test:up, port 4111 free (stop dev:mastra), OPENAI_API_KEY.
// Usage: npm run eval:voice-application -- [--only=A,B,C,D,E] [--shots=dir] [--label=name]
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import OpenAI from "openai";
import { chromium } from "playwright-core";
import { loadTestDatabaseTarget } from "../../src/config/database.ts";
import { startTestServer } from "./_test-server.mjs";

const arg = (n, d) => (process.argv.find((a) => a.startsWith(`--${n}=`)) ?? `--${n}=${d}`).split("=").slice(1).join("=");
const ONLY = arg("only", "A,B,C,D,E").split(",");
const SHOTS = arg("shots", "");
const LABEL = arg("label", "run");
const VERBOSE = process.argv.includes("--verbose");
const CHROME = process.platform === "win32" ? "C:/Program Files/Google/Chrome/Application/chrome.exe" : "/usr/bin/google-chrome";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (SHOTS) await mkdir(SHOTS, { recursive: true });

// ---------- services ----------
if (await fetch("http://localhost:4111/api/tools").then(() => true, () => false)) throw new Error("Port 4111 is in use. Stop the Mastra dev server first: this evaluation starts its own, on the test database.");
const web = await startTestServer(3056);
const mastraLog = [];
const mastra = spawn(process.execPath, [path.join("node_modules", "mastra", "dist", "index.js"), "dev"], { env: { ...process.env, DATABASE_URL: loadTestDatabaseTarget().url, MASTRA_TELEMETRY_DISABLED: "1" }, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
for (const s of [mastra.stdout, mastra.stderr]) s.on("data", (d) => mastraLog.push(String(d)));
const stopMastra = () => { try { if (process.platform === "win32") mastra.kill(); else process.kill(-mastra.pid, "SIGTERM"); } catch { /* already gone */ } };
process.on("exit", stopMastra);
for (let i = 0; ; i++) {
  if (await fetch("http://localhost:4111/api/tools").then((r) => r.ok, () => false)) break;
  if (i > 120) throw new Error(`Mastra did not start: ${mastraLog.join("").slice(-600)}`);
  await sleep(500);
}

// ---------- synthetic speech ----------
const tts = new OpenAI();
await mkdir(".smoke/clips/application", { recursive: true });
async function clip(text) {
  const file = `.smoke/clips/application/${createHash("sha256").update(text).digest("hex").slice(0, 16)}.wav`;
  try {
    return (await readFile(file)).toString("base64");
  } catch {
    const r = await tts.audio.speech.create({ model: "gpt-4o-mini-tts", voice: "coral", input: text, response_format: "wav", instructions: "Speak clearly, at a normal conversational pace." });
    const buf = Buffer.from(await r.arrayBuffer());
    await writeFile(file, buf);
    return buf.toString("base64");
  }
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ["--autoplay-policy=no-user-gesture-required", "--use-fake-ui-for-media-stream"] });
const context = await browser.newContext({ permissions: ["microphone"], viewport: { width: 1180, height: 1000 } });
await context.addInitScript(() => {
  const ctx = new AudioContext({ sampleRate: 48000 });
  const dest = ctx.createMediaStreamDestination();
  const floor = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
  const ch = floor.getChannelData(0);
  for (let i = 0; i < ch.length; i++) ch[i] = (Math.random() * 2 - 1) * 0.002;
  const loop = ctx.createBufferSource();
  loop.buffer = floor;
  loop.loop = true;
  loop.connect(dest);
  loop.start();
  const play = (buffer) => { const s = ctx.createBufferSource(); s.buffer = buffer; s.connect(dest); s.start(); return buffer.duration; };
  window.__say = async (b64) => { await ctx.resume(); return play(await ctx.decodeAudioData(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer)); };
  // Reversed speech: voice-like, without words.
  window.__noise = async (b64) => {
    await ctx.resume();
    const src = await ctx.decodeAudioData(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer);
    const rev = ctx.createBuffer(1, src.length, src.sampleRate);
    const a = src.getChannelData(0), b = rev.getChannelData(0);
    for (let i = 0; i < a.length; i++) b[i] = a[a.length - 1 - i] * 0.5;
    return play(rev);
  };
  navigator.mediaDevices.getUserMedia = async () => { await ctx.resume(); return dest.stream; };
});
const page = await context.newPage();
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(e.message));
const grantsSeen = [];
page.on("request", (r) => { if (/grant=/.test(r.url())) pageErrors.push("a grant appeared in a URL"); });
let snap = null;
page.on("response", async (r) => {
  if (r.url().endsWith("/state") && r.ok()) snap = await r.json().catch(() => snap);
  if (r.url().endsWith("/voice-grant") && r.ok()) grantsSeen.push((await r.json().catch(() => ({}))).grant);
});

// ---------- results ----------
const results = [];
const check = (scenario, what, ok, detail = "") => { results.push({ scenario, what, ok: Boolean(ok), detail }); console.log(`${ok ? "PASS" : "FAIL"} [${scenario}] ${what}${ok ? "" : ` ${detail}`}`); };
const metrics = { firstAudible: [], interruption: [], transcript: [], gate: [], tool: [], database: [], context: [], plainReply: [], toolReply: [] };
const seenSessions = new Map();
const heard = [];
function harvest() {
  if (!snap) return;
  const id = snap.session.sessionId;
  const s = seenSessions.get(id) ?? { timeline: new Map(), metrics: new Map(), turns: new Map() };
  for (const e of snap.timeline) s.timeline.set(e.seq, e);
  for (const m of snap.clientMetrics) s.metrics.set(`${m.kind}:${m.atMs}`, m);
  for (const t of snap.inputTurns) s.turns.set(t.turnId, t);
  seenSessions.set(id, s);
}
const timeline = () => { harvest(); return [...(seenSessions.get(snap?.session.sessionId)?.timeline.values() ?? [])].sort((a, b) => a.seq - b.seq); };

// ---------- the saved application, through the web API ----------
let appId = null;
const api = (p, body) => page.evaluate(async ([url, b]) => { const r = await fetch(url, b === null ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }); return { status: r.status, body: await r.json() }; }, [`/api/applications/${appId}${p}`, body ?? null]);
const saved = async () => (await api("")).body.view;
const all = (v) => [...v.sections.flatMap((s) => s.fields), ...v.sections.flatMap((s) => s.groups).flatMap((g) => g.records).flatMap((r) => r.fields)];
const field = (v, key) => all(v).find((f) => f.key === key);
const group = (v, id) => v.sections.flatMap((s) => s.groups).find((g) => g.groupId === id);
const command = async (c) => { const v = await saved(); const r = await api("/commands", { commandId: randomUUID(), expectedRevision: v.revision, command: c }); if (!r.body.ok) throw new Error(`${JSON.stringify(c)}: ${r.body.code}`); return r.body; };
const address = (key) => { const i = key.indexOf("/"); return i < 0 ? { fieldId: key, recordId: null } : { recordId: key.slice(0, i), fieldId: key.slice(i + 1) }; };
/** Leaves every open question for later except the wanted ones, so a conversation starts where the scenario needs it. Before a call only. */
async function keepOnly(wanted) {
  for (let guard = 0; guard < 200; guard++) {
    const v = await saved();
    const s = v.steps.find((x) => ("key" in x ? !wanted(x.key) : !wanted(x.groupId)));
    if (!s) return;
    if (!("key" in s)) await command({ type: "set_collection", groupId: s.groupId, status: "deferred" });
    else if (s.kind === "review") await command({ type: "reaffirm", address: address(s.key) });
    else await command({ type: "set_aside", address: address(s.key), as: "deferred" });
  }
}

// ---------- the caller ----------
const conversation = () => snap?.conversation ?? null;
const waitFor = async (fn, ms, what) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(80); } if (what) throw new Error(`timed out: ${what}`); return false; };
const speaking = async () => (await page.locator(".voice-state strong").innerText().catch(() => "")) === "Assistant is speaking";
/** The assistant has answered the newest turn and its audio has finished. */
async function settled(after = 0, ms = 40_000) {
  await waitFor(async () => {
    const t = timeline().filter((e) => e.seq > after);
    const started = t.filter((e) => e.kind === "model_audio_started").at(-1);
    const requested = t.filter((e) => ["response_requested", "response_created", "tool_executed"].includes(e.kind)).at(-1);
    const finished = t.filter((e) => e.kind === "model_audio_delivered" || e.kind === "model_audio_interrupted").at(-1);
    return started && finished && finished.seq > started.seq && (!requested || requested.seq < finished.seq);
  }, ms, "the assistant to finish");
  await waitFor(async () => !(await speaking()), 5000);
  await sleep(350);
}
const lastSeq = () => timeline().at(-1)?.seq ?? 0;
async function say(text, { wait = true } = {}) {
  const mark = lastSeq();
  if (VERBOSE) console.log(`   caller: ${text}`);
  await page.evaluate((b) => window.__say(b), await clip(text));
  if (wait) {
    await waitFor(() => timeline().some((e) => e.seq > mark && e.kind === "turn_decided"), 20_000, `turn for "${text}"`);
    await settled(mark);
    heard.push({ said: text, heard: await page.locator(".voice-transcript li.user").last().innerText().catch(() => "") });
  }
  return mark;
}
async function startVoice() {
  snap = null;
  await page.getByRole("button", { name: "Start voice" }).click();
  await waitFor(() => snap?.session?.sidebandStatus === "open", 25_000, "the voice connection");
  await settled();
}
async function endVoice() {
  harvest();
  await page.getByRole("button", { name: "End voice" }).click();
  await page.getByRole("button", { name: "Start voice" }).waitFor({ timeout: 10_000 });
}
async function openApplication(start) {
  await page.goto(`${web.url}/application`);
  await page.getByRole("button", { name: start === "example" ? "Start with the example family" : "Start a new application" }).click();
  await page.locator(".save.saved").waitFor();
  appId = new URL(page.url()).searchParams.get("id");
}

/** Answers whatever is asked, from `answers` (by field, optionally per person), until `until` holds. */
async function converse(answers, until, maxTurns = 60) {
  const misses = [];
  let sameFor = 0;
  let last = "";
  for (let i = 0; i < maxTurns; i++) {
    const c = conversation();
    const v = await saved();
    if (await until(v, c)) return misses;
    const where = `${c.kind}:${c.key ?? c.listId}`;
    sameFor = where === last ? sameFor + 1 : 0;
    last = where;
    if (sameFor >= 5) throw new Error(`stuck at ${where}`);
    if (c.kind === "confirm" || c.kind === "review") {
      const f = field(v, c.key);
      const value = f.pending?.display ?? f.previous;
      const id = address(c.key).fieldId;
      const person = v.people.find((p) => p.recordId === c.personId)?.name ?? null;
      const want = expected[`${person}:${id}`] ?? expected[id];
      const right = want === undefined || want === value;
      if (!right) misses.push(`${id}: heard "${value}"`);
      await say(right ? "Yes, that's correct." : "No, that's not right.");
      continue;
    }
    const person = v.people.find((p) => p.recordId === c.personId)?.name ?? null;
    const id = c.key ? address(c.key).fieldId : c.listId;
    const a = answers[`${person}:${id}`] ?? answers[id] ?? answers["*"] ?? "Skip that for now, please.";
    const text = typeof a === "function" ? a(v, c) : Array.isArray(a) ? a[Math.min(sameFor, a.length - 1)] : a;
    if (sameFor > 0) misses.push(`${id}: asked again (${sameFor})`);
    await say(text);
  }
  throw new Error("too many turns");
}
/** What the synthetic caller means, to notice a wrong read-back. */
const expected = {
  "applicant.first_name": "Maria", "applicant.last_name": "Example", "applicant.phone": "(614) 555-0100", "Maria:person.first_name": "Maria", "Maria:person.last_name": "Example", "Maria:person.date_of_birth": "03/14/1988",
  "Daniel:person.first_name": "Daniel", "Lucia:person.first_name": "Lucia", "applicant.home_address": "100 Sample Street, Columbus, OH 43004", "employment.employer_name": "Green Garden", "employment.gross_pay": "$1,200.00 gross", "employment.pay_frequency": "Biweekly",
};

/** What the assistant said last, as the page shows it. */
const lastSaid = async () => (await page.locator(".voice-transcript li:not(.user)").last().innerText().catch(() => "")).replace(/^Assistant[^:]*:\s*/, "");
/** Filler the owner heard instead of a question (TASK-003D.1). */
const FILLER = /next question whenever|let me think about the next|don.t have the next question|read whatever is on/i;
const deliveries = () => { harvest(); const t = [...seenSessions.values()].flatMap((x) => [...x.timeline.values()]); const n = (f) => t.filter(f).length; return { questionsLeftOut: n((e) => e.kind === "question" && e.status === "not_said"), readBacksLeftOut: n((e) => e.kind === "read_back" && e.status === "not_said"), repeatedAutomatically: n((e) => e.kind === "reply_incomplete"), neverDelivered: n((e) => e.kind === "question" && e.status === "undelivered") }; };

async function scenario(name, work) {
  if (!ONLY.includes(name)) return;
  try {
    await work();
  } catch (e) {
    check(name, "completed", false, e.message);
    if (VERBOSE) { await page.getByRole("button", { name: "Show all" }).click({ timeout: 1000 }).catch(() => undefined); console.log((await page.locator(".voice-transcript li").allInnerTexts()).slice(-30).join("\n")); }
    if (VERBOSE) console.log(timeline().slice(-25).map((x) => JSON.stringify(x)).join("\n"));
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/voice-failure-${name}.png`, fullPage: true });
  }
  harvest();
  await page.getByRole("button", { name: "End voice" }).click({ timeout: 1500 }).catch(() => undefined);
}

// ---------- A: scenarios 1, 2, 3 and 8 ----------
await scenario("A", async () => {
  await openApplication("empty");
  await startVoice();
  const basics = {
    "parties.respondent_role": ["I'm the contact person.", "The contact person."], "parties.contact_is_person_1": "Yes.", "parties.wants_authorized_representative": "No.",
    "applicant.first_name": ["My first name is Maria.", "Maria, M, A, R, I, A."], "applicant.middle_name": "No, I don't have one.", "applicant.last_name": ["My last name is Example.", "Example, E, X, A, M, P, L, E."], "applicant.suffix": "No.", "applicant.is_homeless": "No.",
    "applicant.home_address": ["100 Sample Street, Columbus, Ohio, 43004.", "It's 100 Sample Street, in Columbus, Ohio. The zip code is 4 3 0 0 4."], "applicant.mailing_address_differs": ["No.", "No, it's not different."], "applicant.phone": ["It's 614, 555, 0100.", "6 1 4. 5 5 5. 0 1 0 0."], "applicant.other_phone": "No.", "applicant.wants_email": "No.",
    "applicant.preferred_language": "No.", "application.health_programs": ["Medicaid for families.", "Medicaid for Adults, Children, or Families."], "application.additional_programs": "No.",
    household_member: "Yes.",
    "person.first_name": ["My first name is Maria.", "Maria, M, A, R, I, A."], "person.middle_name": "I don't have one.", "person.last_name": ["Example.", "My last name is Example, E, X, A, M, P, L, E."], "person.suffix": "No.", "person.date_of_birth": ["March 14th, 1988.", "I was born on March 14, 1988."], "person.sex": "Female.",
    "person.plans_to_file_taxes": "No.", "person.claimed_as_dependent": "No.", "person.is_married": "Yes.", "person.wants_health_coverage": "No.",
  };
  const misses = await converse(basics, (v, c) => c.kind === "more" && c.listId === "household_member", 90);
  let v = await saved();
  const p1 = v.people[0].recordId;
  for (const [k, want] of [["applicant.first_name", "Maria"], ["applicant.last_name", "Example"], ["applicant.phone", "(614) 555-0100"], ["applicant.home_address", "100 Sample Street, Columbus, OH 43004"], [`${p1}/person.date_of_birth`, "03/14/1988"], [`${p1}/person.sex`, "Female"], [`${p1}/person.is_married`, "Yes"]]) check("1 applicant", `${k} is saved and confirmed`, field(v, k)?.confirmed === want, `got ${field(v, k)?.confirmed} (${field(v, k)?.state})`);
  check("1 applicant", "nothing wrong was confirmed", all(v).filter((f) => f.confirmed !== null && expected[f.address.fieldId] && expected[f.address.fieldId] !== f.confirmed).length === 0);
  console.log(`   repeats: ${JSON.stringify(misses)}`);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/voice-1.png`, fullPage: true });

  await say("My husband Daniel and my daughter Lucia live with me.");
  v = await saved();
  check("2 household", "both people became records, with nothing confirmed yet", v.people.length === 3 && v.people.slice(1).every((p) => p.relationship === null), JSON.stringify(v.people.map((p) => p.label)));
  check("2 household", "names are pending, dates of birth and coverage unanswered", v.people.slice(1).every((p) => field(v, `${p.recordId}/person.date_of_birth`).state === "unanswered" && field(v, `${p.recordId}/person.wants_health_coverage`).state === "unanswered"));
  const daniel = v.people[1].recordId;

  // Scenario 8: hang up while Daniel's name is read back but not confirmed, reload, call again.
  check("8 resume", "a value is pending when the call ends", field(v, `${daniel}/person.first_name`).pending !== null);
  await endVoice();
  await page.reload();
  await page.locator(".save.saved").waitFor();
  v = await saved();
  check("8 resume", "after the refresh the same application is open, with the pending value", page.url().includes(appId) && field(v, `${daniel}/person.first_name`).pending !== null);
  await startVoice();
  check("8 resume", "the new call reads the pending value back before anything is confirmed", conversation().kind === "confirm" && conversation().readBack === "delivered" && field(await saved(), `${daniel}/person.first_name`).confirmed === null, JSON.stringify(conversation()));
  const his = { "Daniel:person.middle_name": "No middle name. He doesn't have one.", "Daniel:person.last_name": ["His last name is Example.", "Example, E, X, A, M, P, L, E."], "Daniel:person.date_of_birth": "July 2nd, 1986.", "Daniel:person.sex": "Male.", "Daniel:person.lives_with_person_1": "Yes.", "Daniel:person.relationship_to_person_1": "He's my husband.", "Daniel:person.plans_to_file_taxes": "No.", "Daniel:person.claimed_as_dependent": "No.", "Daniel:person.is_married": "Yes.", "Daniel:person.wants_health_coverage": "No, he doesn't." };
  await converse(his, (w) => field(w, `${daniel}/person.wants_health_coverage`).confirmed !== null, 50);
  v = await saved();
  check("2 household", "Daniel's answers are his own", field(v, `${daniel}/person.first_name`).confirmed === "Daniel" && field(v, `${daniel}/person.date_of_birth`).confirmed === "07/02/1986" && field(v, `${p1}/person.date_of_birth`).confirmed === "03/14/1988", JSON.stringify([field(v, `${daniel}/person.first_name`).confirmed, field(v, `${daniel}/person.date_of_birth`).confirmed]));
  check("3 coverage", "he does not need coverage, and the follow-ups are skipped", field(v, `${daniel}/person.wants_health_coverage`).confirmed === "No" && field(v, `${daniel}/person.is_pregnant`).state === "not_applicable");
  check("3 coverage", "income still applies", v.sections.find((s) => s.sectionId === "step_3").applicability === "applicable" && field(v, "income.employment_statuses").state === "unanswered");
  await endVoice();
});

// ---------- D: the owner's call (TASK-003D.1): a helper, an empty application, at least 20 questions in a row ----------
await scenario("D", async () => {
  const before = { ...expected };
  Object.assign(expected, { "applicant.first_name": "Emily", "parties.respondent_role": "Someone helping", "Robert:person.first_name": "Robert", "Robert:person.last_name": "Example", "Robert:person.date_of_birth": "03/14/1988" });
  const asked = new Set();
  const fillers = [];
  const watch = (until) => async (v, c) => {
    if (c.kind === "answer" || c.kind === "add" || c.kind === "more") asked.add(c.key ?? c.kind + c.listId);
    const said = await lastSaid();
    if (FILLER.test(said)) fillers.push(said);
    return until(v, c);
  };
  const answers = {
    "parties.respondent_role": ["I'm helping someone.", "Someone helping."], "parties.contact_is_person_1": "No.", "parties.wants_authorized_representative": "No.",
    "applicant.first_name": ["Emily.", "Emily, E, M, I, L, Y."], "applicant.middle_name": "She doesn't have one.", "applicant.last_name": ["Her last name is Example.", "Example, E, X, A, M, P, L, E."], "applicant.suffix": "No.", "applicant.is_homeless": "No.",
    "applicant.home_address": ["100 Sample Street, Columbus, Ohio, 43004.", "It's 100 Sample Street, in Columbus, Ohio. The zip code is 4 3 0 0 4."], "applicant.mailing_address_differs": "No.", "applicant.phone": ["It's 614, 555, 0100.", "6 1 4. 5 5 5. 0 1 0 0."], "applicant.other_phone": "No.", "applicant.wants_email": "No.", "applicant.preferred_language": "No.",
    "application.health_programs": ["Medicaid for families.", "Medicaid for Adults, Children, or Families."], "application.additional_programs": "No.", household_member: ["Robert.", "His name is Robert."],
    "person.first_name": ["Robert.", "Robert, R, O, B, E, R, T."], "person.middle_name": "He doesn't have one.", "person.last_name": ["His last name is Example.", "Example, E, X, A, M, P, L, E."], "person.suffix": "No.", "person.date_of_birth": ["March 14th, 1988.", "He was born on March 14, 1988."], "person.sex": "Male.",
    "person.plans_to_file_taxes": "No.", "person.claimed_as_dependent": "No.", "person.is_married": "No.", "person.wants_health_coverage": "Yes.",
  };
  try {
    await openApplication("empty");
    await startVoice();
    const misses = await converse(answers, watch((v) => field(v, "applicant.first_name").confirmed !== null), 25);
    let v = await saved();
    let said = await lastSaid();
    check("D helper", "right after Emily is confirmed the assistant asks for the middle name", conversation().key === "applicant.middle_name" && /middle name/i.test(said), said);
    const { revision } = v;
    await say("What's the next question?");
    v = await saved();
    said = await lastSaid();
    check("D helper", "\"What's the next question?\" is answered with that question, and nothing is skipped or changed", v.revision === revision && field(v, "applicant.middle_name").state === "unanswered" && /middle name/i.test(said), `${v.revision} ${said}`);
    misses.push(...(await converse(answers, watch((w, c) => asked.size >= 24 || c.kind === "done"), 90)));
    v = await saved();
    console.log(`   questions asked in a row: ${asked.size}; repeats: ${JSON.stringify(misses)}`);
    check("D helper", "at least 20 different questions in one call, without positioning", asked.size >= 20, `${asked.size}`);
    check("D helper", "no filler instead of a question", fillers.length === 0, JSON.stringify(fillers));
    check("D helper", "the contact person and the household member are kept apart", field(v, "applicant.first_name").confirmed === "Emily" && v.people[0]?.name === "Robert", JSON.stringify([field(v, "applicant.first_name").confirmed, v.people.map((p) => p.label)]));
    check("D helper", "Appendix C is not needed for a helper", v.sections.find((x) => x.sectionId === "appendix_c").applicability === "not_applicable");
    check("D helper", "nothing wrong was confirmed", all(v).filter((f) => f.confirmed !== null && expected[f.address.fieldId] && expected[f.address.fieldId] !== f.confirmed && f.address.recordId === null).length === 0);
    await endVoice();
  } finally {
    for (const k of Object.keys(expected)) delete expected[k];
    Object.assign(expected, before);
  }
});

// ---------- E: healthcare staff who name a representative; an authorized representative ----------
await scenario("E", async () => {
  const c = (v) => v.sections.find((x) => x.sectionId === "appendix_c").applicability;
  await openApplication("empty");
  await startVoice();
  await converse({ "parties.respondent_role": ["I'm a nurse at the clinic, helping a patient.", "I'm someone helping."], "parties.contact_is_person_1": "Yes.", "parties.wants_authorized_representative": "Yes." }, (v) => field(v, "parties.wants_authorized_representative").confirmed !== null, 20);
  let v = await saved();
  let said = await lastSaid();
  check("E staff", "a nurse is recorded as helping", field(v, "parties.respondent_role").confirmed === "Someone helping", field(v, "parties.respondent_role").confirmed);
  check("E staff", "naming a representative makes Appendix C needed, it is said, and the next question follows", c(v) === "applicable" && /appendix c/i.test(said) && /first name/i.test(said), said);
  await endVoice();
  await openApplication("empty");
  await startVoice();
  await converse({ "parties.respondent_role": ["I'm her authorized representative.", "An authorized representative."], "parties.contact_is_person_1": "Yes." }, (w, x) => field(w, "parties.contact_is_person_1").confirmed !== null || x.key === "applicant.first_name", 20);
  v = await saved();
  said = await lastSaid();
  check("E representative", "Appendix C is needed, and the representative is not asked whether one should be named", c(v) === "applicable" && field(v, "parties.wants_authorized_representative").state === "not_applicable" && conversation().key === "applicant.first_name", JSON.stringify(conversation()));
  check("E representative", "the next question is about the contact person, not 'you'", /contact person.s first name/i.test(said), said);
  await endVoice();
});

// ---------- B: scenarios 4, 5, 6 ----------
await scenario("B", async () => {
  await openApplication("example");
  const wanted = new Set(["employment", "income.anyone_left_job", "coverage.job_coverage_offered"]);
  await keepOnly((k) => wanted.has(k));
  let v = await saved();
  const maria = v.people[0].recordId;
  const before = group(v, "employment").records.length;
  await startVoice();
  check("4 employment", "the call starts at the job list", conversation().listId === "employment" && conversation().kind === "more", JSON.stringify(conversation()));
  await say("Yes, I have another job.");
  const job = () => group(v, "employment").records.at(-1).recordId;
  v = await saved();
  check("4 employment", "a further job was added for the same person", group(v, "employment").records.length === before + 1 && group(v, "employment").records.at(-1).parentId === maria);
  const misses = await converse({ "employment.employer_name": ["I work at Green Garden.", "Green Garden."], "employment.employer_address": "Skip that for now, please.", "employment.gross_pay": ["1200 dollars.", "Yes, it's before taxes.", "1200 dollars before taxes."], "employment.pay_frequency": ["Every two weeks.", "I'm paid every two weeks."] }, (w) => field(w, `${job()}/employment.pay_frequency`)?.confirmed != null, 30);
  v = await saved();
  check("4 employment", "employer, gross pay and frequency are saved for the new job", field(v, `${job()}/employment.employer_name`).confirmed === "Green Garden" && field(v, `${job()}/employment.gross_pay`).confirmed === "$1,200.00 gross" && field(v, `${job()}/employment.pay_frequency`).confirmed === "Biweekly", JSON.stringify(group(v, "employment").records.at(-1).fields.map((f) => f.confirmed)));
  check("4 employment", "the first job is unchanged", group(v, "employment").records[0].fields.find((f) => f.address.fieldId === "employment.gross_pay").confirmed === "$850.00 gross");
  console.log(`   repeats: ${JSON.stringify(misses)}`);

  // Scenario 5
  const first = group(v, "employment").records[0].recordId;
  const pay = `${first}/employment.gross_pay`;
  for (let i = 0; i < 3 && field(await saved(), pay).pending === null; i++) await say(i === 0 ? "I need to change my pay at Sample Bakery. It's 900 dollars before taxes." : "900 dollars before taxes.");
  v = await saved();
  check("5 correction", "the old amount stays confirmed while the new one is pending", field(v, pay).confirmed === "$850.00 gross" && field(v, pay).pending?.display === "$900.00 gross", JSON.stringify([field(v, pay).confirmed, field(v, pay).pending]));
  await waitFor(() => conversation().readBack === "delivered", 5000);
  await say("Yes, that's correct.");
  v = await saved();
  check("5 correction", "after the yes the new amount is confirmed and the old one is in the history", field(v, pay).confirmed === "$900.00 gross" && v.inactive.some((x) => x.value === "$850.00 gross" && x.reason === "replaced"), field(v, pay).confirmed);

  // Scenario 6
  await converse({ employment: "No, that's everything.", "income.anyone_left_job": "No.", "coverage.job_coverage_offered": "Yes." }, (w) => field(w, "coverage.job_coverage_offered").confirmed !== null, 20);
  v = await saved();
  const appendix = v.sections.find((s) => s.sectionId === "appendix_a");
  check("6 appendix", "employer coverage was confirmed and Appendix A is now needed", field(v, "coverage.job_coverage_offered").confirmed === "Yes" && appendix.applicability === "applicable");
  check("6 appendix", "none of its questions were asked or answered", appendix.groups.every((g) => g.records.length === 0));
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/voice-2.png`, fullPage: true });
  await endVoice();
});

// ---------- C: scenarios 7, 9, 10, replacement ----------
await scenario("C", async () => {
  await openApplication("example");
  let v = await saved();
  const lucia = v.people[2].recordId;
  const keys = ["person.is_pregnant", "person.served_in_military", "person.in_school"].map((k) => `${lucia}/${k}`);
  const often = `${group(v, "employment").records[1].recordId}/employment.pay_frequency`;
  await keepOnly((k) => keys.includes(k) || k === often);
  await startVoice();

  // Scenario 10: silence, then voice-like noise.
  let mark = lastSeq();
  const quiet = (await saved()).revision;
  await sleep(8000);
  check("10 noise", "silence: no reply, nothing changed", !timeline().some((e) => e.seq > mark && e.kind === "response_created") && (await saved()).revision === quiet);
  mark = lastSeq();
  const noise = await clip("The children were playing in the garden and laughing all afternoon long.");
  await page.evaluate((b) => window.__noise(b), noise);
  await sleep(9000);
  const turns = [...(seenSessions.get(snap.session.sessionId)?.turns.values() ?? [])];
  check("10 noise", "voice-like noise changes nothing", (await saved()).revision === quiet, JSON.stringify(turns.map((t) => `${t.decision}:${t.reason}`)));
  await settled(0).catch(() => undefined);

  // Scenario 7: cut the read-back off.
  const asked = conversation().key;
  await say("No.", { wait: false });
  await waitFor(() => conversation()?.kind === "confirm", 20_000, "a pending answer");
  await waitFor(async () => speaking(), 10_000, "the read-back to start");
  await sleep(500);
  mark = lastSeq();
  await say("Hold on a second.", { wait: false });
  await waitFor(() => timeline().some((e) => e.seq > mark && e.kind === "model_audio_interrupted"), 8000, "the interruption");
  check("7 interruption", "the interrupted read-back does not count", conversation().readBack !== "delivered" && field(await saved(), asked).confirmed === null);
  await settled(mark);
  v = await saved();
  check("7 interruption", "nothing was confirmed without a new read-back and a yes", field(v, asked).confirmed === null && field(v, asked).pending !== null, field(v, asked).state);
  for (let i = 0; i < 3 && field(await saved(), asked).confirmed === null; i++) {
    await waitFor(() => conversation().readBack === "delivered", 3000);
    await say("Yes, that's correct.");
  }
  check("7 interruption", "after a complete read-back the yes counts", field(await saved(), asked).confirmed === "No");

  // Scenario 9: the same field is edited on screen while the assistant works on it.
  const edited = conversation().key;
  await say("No.", { wait: false });
  await waitFor(() => conversation()?.kind === "confirm" && conversation().key === edited, 20_000, "a pending answer");
  await waitFor(async () => speaking(), 10_000, "the read-back to start");
  await page.getByRole("button", { name: "Answer this on screen" }).click();
  const card = page.getByRole("main").locator("li.row", { has: page.getByRole("heading", { level: 4 }) });
  await card.getByRole("button", { name: "Change it" }).click();
  await card.getByLabel("Yes", { exact: true }).check();
  await card.getByRole("button", { name: "Confirm: Yes" }).click();
  await waitFor(async () => field(await saved(), edited).confirmed === "Yes", 8000, "the manual edit");
  const manual = (await saved()).revision;
  mark = lastSeq();
  await say("Yes, that's correct.");
  v = await saved();
  check("9 manual edit", "the manual answer stays; the old read-back confirms nothing", field(v, edited).confirmed === "Yes", `${field(v, edited).confirmed}`);
  await waitFor(() => conversation().revision >= manual, 5000);
  check("9 manual edit", "the assistant continues from the new state", conversation().key !== edited || conversation().revision >= manual, JSON.stringify(conversation()));
  check("9 manual edit", "the page never showed a conflict as saved", (await page.locator(".save").innerText()) === "Saved");

  // A second tab takes over.
  const second = await context.newPage();
  await second.goto(page.url());
  await second.getByRole("button", { name: "Start voice" }).click();
  await page.getByText("Voice was started somewhere else").waitFor({ timeout: 25_000 });
  check("replacement", "starting voice in another tab ends it here", true);
  await second.getByRole("button", { name: "End voice" }).click();
  await second.close();
});

// ---------- safety of what was logged and stored ----------
for (const g of grantsSeen) if (`${mastraLog.join("")}${web.log.join("")}`.includes(g)) check("safety", "no grant in a server log", false);
check("safety", "no answers or connection details in the server logs", !/Sample Bakery|Green Garden|Lucia|postgres(ql)?:\/\//.test(`${mastraLog.join("")}${web.log.join("")}`));
const stored = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage, c: document.cookie }));
check("safety", "no grant, token or answer in browser storage", stored === '{"c":""}', stored);
check("safety", "no page errors", pageErrors.length === 0, pageErrors.join("; "));
check("safety", "the timeline contains no answers", ![...seenSessions.values()].some((s) => /Maria|Daniel|Lucia|Example|Bakery|Garden|1988-|\/1988|555-0100|Sample Street/.test(JSON.stringify([...s.timeline.values()]))));

// ---------- measurements ----------
const num = (xs) => { const s = xs.filter((x) => typeof x === "number").sort((a, b) => a - b); return s.length ? { n: s.length, median: s[Math.floor(s.length / 2)], p90: s[Math.floor(s.length * 0.9)], min: s[0], max: s.at(-1) } : { n: 0 }; };
for (const s of seenSessions.values()) {
  const t = [...s.timeline.values()].sort((a, b) => a.seq - b.seq);
  for (const m of s.metrics.values()) metrics[m.kind === "interruption_to_silence" ? "interruption" : "firstAudible"].push(m.valueMs);
  for (const e of t) {
    if (e.kind === "tool_executed") metrics.tool.push(e.durationMs);
    if (e.kind === "command" && e.code !== "load") metrics.database.push(e.durationMs);
    if (e.kind === "model_audio_started" && e.sinceSpeechStoppedMs) {
      // Was a tool call needed between the user's turn and this audio?
      const turn = t.filter((x) => x.seq < e.seq && x.kind === "user_turn_committed").at(-1);
      const tool = t.some((x) => x.seq > (turn?.seq ?? 0) && x.seq < e.seq && x.kind === "tool_executed");
      metrics[tool ? "toolReply" : "plainReply"].push(e.sinceSpeechStoppedMs);
    }
    if (e.kind === "turn_decided") {
      const tr = t.filter((x) => x.seq < e.seq && x.turnId === e.turnId && x.kind === "user_transcript").at(-1);
      if (tr) metrics.gate.push(e.atMs - tr.atMs);
      const next = t.find((x) => x.seq > e.seq && x.kind === "response_requested");
      if (next && e.status === "accepted") metrics.context.push(next.atMs - e.atMs);
    }
  }
  for (const u of s.turns.values()) metrics.transcript.push(u.transcriptLatencyMs);
}
const summary = {
  label: LABEL, at: new Date().toISOString(), checks: results.length, passed: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok),
  delivery: deliveries(),
  ms: {
    speechCommittedToTranscript: num(metrics.transcript), gateDecision: num(metrics.gate), acceptedTurnToReplyRequested: num(metrics.context), toolExecution: num(metrics.tool), databaseCommand: num(metrics.database),
    firstAudibleAfterSpeechStopped_browser: num(metrics.firstAudible), firstAudio_withoutTool_server: num(metrics.plainReply), firstAudio_withTool_server: num(metrics.toolReply), interruptionToSilence_browser: num(metrics.interruption),
  },
};
console.log(`delivery: ${JSON.stringify(summary.delivery)}`);
console.log(JSON.stringify(summary.ms, null, 1));
await writeFile(`.smoke/application-voice-eval-${LABEL}.json`, JSON.stringify({ method: "Chrome headless, fake microphone with synthetic TTS and reversed-speech noise, real WebRTC and OpenAI Realtime, real Mastra and PostgreSQL test database", ...summary, results, heard, timelines: [...seenSessions.values()].map((s) => [...s.timeline.values()].sort((a, b) => a.seq - b.seq)) }, null, 2));
await browser.close();
await web.stop();
stopMastra();
const ok = summary.failed.length === 0;
console.log(`${summary.passed}/${summary.checks} checks passed`);
console.log(ok ? "VOICE APPLICATION EVALUATION PASSED" : "VOICE APPLICATION EVALUATION FAILED");
process.exit(ok ? 0 : 1);

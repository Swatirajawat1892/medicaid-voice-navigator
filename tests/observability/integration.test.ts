import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { syntheticHousehold } from "@forms/ohio-medicaid/2025-11/synthetic-application";
import { SafeExporter, clean } from "@/observability/sanitization";
import { knownCode, setFormNames } from "@/observability/vocabulary";
import { memoryApplication } from "../voice/talk";
import { Collector, FORM, observe, settle, voiceCall } from "./helpers";

/** TASK-INT-001. What TASK-003D.2 added, as it appears in traces, metrics and logs. The real runtime; only the provider is simulated. SYNTHETIC data. */
let o: ReturnType<typeof observe>;
afterEach(() => { o?.stop(); vi.restoreAllMocks(); });
type Call = Awaited<ReturnType<typeof voiceCall>>;
const PAY = "employment.gross_pay", OFTEN = "employment.pay_frequency", HOME = "applicant.home_address";
const end = async (t: Call) => { t.c.record({ kind: "session_ended", reason: "client_end" }); await settle(); return o.collector; };
const moments = (c: Collector, name: string) => c.named(name).map((s) => s.metadata);
const events = (c: Collector, event: string) => c.named("harness.event").filter((s) => s.metadata.event === event).map((s) => s.metadata);

/** Skips everything before `key`, then has the question asked to the end. */
async function at(key: string, app = memoryApplication(), grouped = false): Promise<Call> {
  o = observe();
  const t = await voiceCall(o.signals, app, { grouped });
  for (let i = 0; i < 150 && t.conversation.snapshot().key !== key; i++) {
    const s = t.conversation.step;
    if (s.kind === "done") throw new Error(`never reached ${key}`);
    app.onScreen("field" in s ? { type: "set_aside", address: s.field.address, as: "deferred" } : { type: "set_collection", groupId: s.group.groupId, status: "deferred" });
    await t.conversation.refresh();
  }
  await t.replies("Welcome."); // the greeting; the runtime then asks for the current question by itself
  await t.replies(t.line());
  o.collector.events.length = o.collector.logs.length = o.collector.metrics.length = 0;
  return t;
}
async function jobRead() {
  const { scenario, ids } = syntheticHousehold();
  const app = memoryApplication(scenario.state);
  const job = app.onScreen({ type: "add_record", groupId: "employment", parentId: ids.maria }).recordId!;
  const address = { fieldId: "employment.employer_name", recordId: job };
  app.onScreen({ type: "confirm", address, candidateId: app.onScreen({ type: "propose", address, raw: "Green Garden" }).candidateId! });
  const t = await at(`${job}/${PAY}`, app, true);
  await t.says("900 dollars before taxes.");
  await t.replies(null, { tool: ["propose_answer", { value: "900" }] });
  await t.replies(t.line());
  await t.says("Every two weeks.");
  await t.replies(null, { tool: ["propose_answer", { value: "biweekly" }] });
  await t.replies(t.line());
  return { t, app, job };
}

describe("confirmation", () => {
  it("a rejected and then recovered confirmation: attempt, retry, candidates, turns, and both decisions in their own turn", async () => {
    const { t, app, job } = await jobRead();
    await t.says("Is that is right?");
    await t.replies(t.line());
    await t.says("Yes.");
    const c = await end(t);
    expect(app.answer(PAY, job).confirmed).not.toBeNull();
    const [first, second] = moments(c, "harness.confirmation");
    expect(first).toMatchObject({ status: "rejected", code: "UNCERTAIN", reason: "question", attempt: 1, retry: 0, grouping: "group", readBackState: "delivered", userTurns: "3-3", turnId: "turn_3" });
    expect(second).toMatchObject({ status: "accepted", code: "AFFIRMED", attempt: 2, retry: 1, grouping: "group", candidates: first!.candidates, userTurns: "4-4", turnId: "turn_4" });
    expect(first!.candidates).toMatch(/^cand_\d+\+cand_\d+$/);
    expect(c.logs.find((l) => l.message === "confirmation.rejected")!.traceId).toBe(c.turn("turn_3").traceId);
    expect(c.values("confirmation", { code: "AFFIRMED", retries: "1", grouping: "group" })).toEqual([1]);
    expect(c.values("form_question", { status: "confirmation_asked" })).toEqual([1]);
    expect(c.values("form_question", { status: "confirmation_asked_again" })).toEqual([1]);
    for (const m of c.metrics) expect(JSON.stringify(m.labels)).not.toMatch(/cand_|vs_|resp_|turn_/);
  });
  it("a group: both commands below the turn's planning, and one result", async () => {
    const { t } = await jobRead();
    await t.says("Yes.");
    const c = await end(t);
    expect(events(c, "group.confirmed")).toMatchObject([{ status: "complete", saved: 2, count: 2, turnId: "turn_3" }]);
    expect(c.values("confirmation_group", { status: "complete" })).toEqual([1]);
  });
  it("a partly saved group says so", async () => {
    const { t, app } = await jobRead();
    const execute = app.port.execute;
    let n = 0;
    app.port.execute = (x, y) => { if (x.type === "confirm" && ++n === 2) app.s.fail = "before"; return execute(x, y); };
    await t.says("Yes.");
    const c = await end(t);
    expect(events(c, "group.partial")).toMatchObject([{ status: "partial", code: "NOT_SAVED", saved: 1, count: 2 }]);
    expect(c.logs.find((l) => l.message === "group.partial")!.level).toBe("warn");
  });
  it("after the last try it is left for the screen; the button there is seen as a confirmation on screen", async () => {
    const { t, app, job } = await jobRead();
    for (let i = 0; i < 3; i++) { await t.says("He started."); await t.replies(t.line()); }
    const address = { fieldId: PAY, recordId: job };
    app.onScreen({ type: "confirm", address, candidateId: app.answer(PAY, job).candidate!.candidateId });
    await t.c.applicationChanged();
    const c = await end(t);
    expect(events(c, "question.left_for_screen").map((e) => [e.fieldId, e.reason, e.retry])).toEqual([[PAY, "not_confirmed", 3], [OFTEN, "not_confirmed", 3]]);
    expect(events(c, "question.confirmed_on_screen")).toMatchObject([{ fieldId: PAY }]);
    expect(c.values("form_question", { status: "left_for_screen" })).toEqual([1, 1]);
  });
});

describe("an address in parts", () => {
  it("shows which parts were asked, understood, unclear and corrected, and never what they are", async () => {
    const app = memoryApplication();
    const t = await at(HOME, app);
    await t.says("4711 Invented Avenue, Columbus, Ohio, 4 3 0 0.");
    await t.replies(null, { tool: ["propose_answer", { value: { line1: "4711 Invented Avenue", city: "Columbus", state: "OH", zip: "4300" } }] });
    await t.replies(t.line());
    await t.says("4 3 0 0 4.");
    await t.replies(t.line());
    await t.says("No, the ZIP code is 4 3 0 0 5.");
    await t.replies(t.line());
    await t.says("Yes.");
    const c = await end(t);
    expect(JSON.stringify(app.answer(HOME).confirmed)).toContain("43005");
    const seen = moments(c, "structured.collect");
    expect(seen.map((s) => s.status)).toEqual(["started", "collecting", "complete", "complete"]);
    expect(seen[1]).toMatchObject({ asked: "zip", accepted: "line1 city state", unclear: "zip", parts: "line1:ok unit:not_said city:ok state:ok zip:missing county:not_said", fieldId: HOME });
    expect(seen[2]).toMatchObject({ accepted: "zip" });
    expect(seen[3]).toMatchObject({ corrected: "zip" });
    expect(c.values("structured_part", { part: "zip", status: "corrected" })).toEqual([1]);
    expect(c.values("structured_answer", { status: "complete" })).toEqual([1, 1]);
    expect(c.logs.map((l) => l.message)).toEqual(expect.arrayContaining(["structured.started", "structured.collecting", "structured.complete"]));
    for (const secret of ["4711", "Invented", "Columbus", "43004", "43005", "4 3 0 0"]) expect(c.everythingButIds).not.toContain(secret);
    expect(c.everythingButIds.length).toBeGreaterThan(c.everything.length / 3); // only IDs are gone
  });
  it("deferred, or a part that fails too often", async () => {
    const t = await at(HOME);
    await t.says("100 Sample Street.");
    await t.replies(null, { tool: ["propose_answer", { value: { line1: "100 Sample Street" } }] });
    await t.replies(t.line());
    for (let i = 0; i < 5; i++) { await t.says("Blue."); await t.replies(t.line().slice(0, 300)); }
    const c = await end(t);
    expect(moments(c, "structured.collect").at(-1)).toMatchObject({ status: "left_for_screen" });
    expect(c.values("structured_retry", {}).length).toBeGreaterThan(1);
    expect(events(c, "question.left_for_screen")).toMatchObject([{ fieldId: HOME, reason: "not_understood" }]);
  });
});

describe("revisions, notices and interruptions", () => {
  it("who made a revision, and what a notice of the page meant", async () => {
    const app = memoryApplication();
    const t = await at("applicant.first_name", app);
    await t.c.applicationChanged(); // nothing new
    app.onScreen({ type: "set_aside", address: { fieldId: "applicant.suffix", recordId: null }, as: "deferred" });
    await t.c.applicationChanged();
    app.onScreen({ type: "set_aside", address: { fieldId: "applicant.first_name", recordId: null }, as: "deferred" });
    await t.c.applicationChanged();
    const c = await end(t);
    expect(c.metrics.filter((m) => m.name === "form_change_notice").map((m) => m.labels.status)).toEqual(["none", "quiet", "obsolete"]);
    expect(c.values("form_revision", { origin: "screen" })).toEqual([1, 1]);
    expect(c.named("harness.notice_change").map((s) => [s.metadata.status, s.outcome])).toEqual([["none", "success"], ["quiet", "success"], ["obsolete", "success"]]);
  });
  it("the microphone filter, the talk button and the chosen modes", async () => {
    const t = await at("applicant.first_name");
    for (const [kind, valueMs] of [["possible_speech", 0], ["sound_held", 320], ["sustained_speech", 410], ["closing_words", 90], ["speech_to_silence", 980], ["talk_pressed", 0], ["talk_released", 2100], ["hold_to_talk_on", 0]] as const) t.recorder!.clientMetric({ kind, valueMs });
    t.recorder!.event({ kind: "speech_filter", status: "active" });
    t.recorder!.clientMetric({ kind: "4711 Invented Avenue", valueMs: 1 });
    const c = await end(t);
    expect(c.metrics.filter((m) => m.name === "voice_sound_filter").map((m) => m.labels.decision)).toEqual(["possible_speech", "sound_held", "sustained_speech", "closing_words"]);
    expect(c.values("voice_sound_filter_ms", { decision: "sound_held" })).toEqual([320]);
    expect(c.values("voice_speech_to_silence_ms")).toEqual([980]);
    expect(c.metrics.filter((m) => m.name === "voice_talk_button").map((m) => m.labels.status)).toEqual(["pressed", "released", "on"]);
    expect(c.values("voice_talk_button_ms")).toEqual([2100]);
    expect(c.named("audio.speech_filter")).toHaveLength(4);
    expect(c.named("voice.session")[0]!.metadata).toMatchObject({ interruptionMode: "controlled", confirmationMode: "immediate" });
    expect(c.everything).not.toContain("Invented");
  });
  it("the talk button is the cause of the interruption, not a suspected false one", async () => {
    const t = await at("applicant.first_name");
    t.c.requestUiFollowUp({ interrupt: true });
    await t.c.idle();
    await t.replies(t.line(), { heard: "playing" });
    t.c.interruptNow();
    await t.ev({ type: "output_audio_buffer.cleared", response_id: "resp_9" });
    await t.says("um");
    const c = await end(t);
    expect(c.values("voice_interruption", { cause: "push_to_talk" })).toEqual([1]);
    expect(c.values("voice_suspected_false_interruption")).toEqual([]);
    expect(c.logs.find((l) => l.message === "assistant.stopped")!.data).toMatchObject({ reason: "push_to_talk" });
  });
});

describe("vocabulary", () => {
  /** Every fixed reason, status and code in the sources that reach telemetry. A new one that is forgotten fails here instead of showing up as "unlisted". */
  it("knows every code that the voice runtime, the harness and the repository can report", () => {
    const files = ["src/core/voice", "src/core/transcript", "src/integrations/realtime", "src/core/harness"].flatMap((d) => readdirSync(d).map((f) => path.join(d, f)));
    const text = files.filter((f) => !/first-name-backend|name-evidence|openai-calls/.test(f)).map((f) => readFileSync(f, "utf8")).join("\n");
    const found = new Set<string>();
    for (const re of [/\breason: "([a-z][a-z0-9_]*)"/g, /\bdecide\("([A-Z_]+)", (?:[^"()]*\? )?"([a-z_]+)"(?: : "([a-z_]+)")?/g, /\brefused\("([A-Z_0-9]+)"/g, /\bno\("([A-Z_0-9]+)"/g, /\bcode: "([A-Z][A-Z_0-9]+)"/g, /\bstopped = "([A-Z_]+)"/g, /stopAssistant\("([a-z_]+)"/g, /record\(\{ kind: "(?:question|structured|group|read_back|outcome_unclear)", status: "([a-z_]+)"/g, /partsLeft\(f, "([a-z_]+)"/g]) {
      for (const m of text.matchAll(re)) m.slice(1).filter(Boolean).forEach((x) => found.add(x));
    }
    expect(found.size).toBeGreaterThan(70);
    expect([...found].filter((x) => knownCode(x) !== x)).toEqual([]);
  });
});

describe("privacy of the new events", () => {
  const SECRETS = ["Zebulon", "4711 Invented Avenue", "43004", "987-65-4320", "(614) 555-0177", "zeb@example.org", "insulin dependent", "sk-invented-1234567890"];
  it("no value gets in through a part, a candidate list, a turn range, a status or an event name", async () => {
    setFormNames(FORM);
    for (const v of SECRETS) {
      for (const key of ["candidates", "userTurns", "readBackState", "grouping", "retries", "part", "parts", "asked", "accepted", "corrected", "unclear", "origin", "interruptionMode", "confirmationMode", "attempt", "retry", "saved"]) {
        for (const bad of [v, `line1:${v}`, `zip ${v}`, `cand_0001+${v}`, { v }, [v]]) expect(JSON.stringify(clean({ [key]: bad }).data), key).not.toContain(v);
      }
    }
    o = observe();
    const t = await voiceCall(o.signals);
    for (const v of SECRETS) {
      t.c.record({ kind: "structured", status: v, parts: `line1:${v}`, asked: v, accepted: `zip ${v}`, corrected: v, unclear: v, fieldId: v, recordId: v });
      t.c.record({ kind: "confirmation", code: v, reason: v, candidates: `cand_0001+${v}`, turns: v, readBack: v, attempt: v as never, retry: v as never });
      t.c.record({ kind: "group", status: v, code: v, candidates: v, saved: v as never });
      t.c.record({ kind: "revision", origin: v });
      t.c.record({ kind: "interruption", reason: v });
      t.c.record({ kind: "application_change_notice", status: v });
      t.recorder!.clientMetric({ kind: v, valueMs: 1 });
      t.recorder!.event({ kind: "speech_filter", status: v });
      t.recorder!.event({ kind: "question", status: "left_for_screen", reason: { nested: v } as never });
    }
    const c = await end(t);
    for (const v of SECRETS) expect(c.everything, v).not.toContain(v);
  });
});

describe("the same call in every state of observability", () => {
  const script = async (signals: Parameters<typeof voiceCall>[0]) => {
    const { scenario, ids } = syntheticHousehold();
    const app = memoryApplication(scenario.state);
    const job = app.onScreen({ type: "add_record", groupId: "employment", parentId: ids.maria }).recordId!;
    const t = await voiceCall(signals, app, { grouped: true });
    for (let i = 0; i < 150 && t.conversation.snapshot().key !== `${job}/employment.employer_name`; i++) {
      const s = t.conversation.step;
      if (s.kind === "done") break;
      app.onScreen("field" in s ? { type: "set_aside", address: s.field.address, as: "deferred" } : { type: "set_collection", groupId: s.group.groupId, status: "deferred" });
      await t.conversation.refresh();
    }
    await t.replies("Welcome.");
    for (const [said, value] of [["I work at Green Garden.", "Green Garden"], ["Yes.", null], ["900 dollars before taxes.", "900"], ["Every two weeks.", "biweekly"], ["Is that is right?", null], ["Yes.", null]] as const) {
      await t.replies(t.line());
      await t.says(said);
      if (value) await t.replies(null, { tool: ["propose_answer", { value }] });
    }
    return { sent: JSON.parse(JSON.stringify(t.sent).replace(/cand_\d+/g, "cand")), state: t.app.s.state, kinds: t.c.timeline.map((e) => `${e.kind}:${e.status ?? ""}:${e.code ?? ""}`) };
  };
  it("sends and saves exactly the same", async () => {
    const plain = await script(null);
    expect(JSON.stringify(plain.state)).toContain("biweekly");
    o = observe();
    expect(await script(o.signals)).toEqual(plain);
    o.stop();
    const gone = () => { throw new Error("storage is gone"); };
    o = observe(Object.assign(new Collector(), { exportTracingEvent: gone, onLogEvent: async () => gone(), onMetricEvent: gone }));
    expect(await script(o.signals)).toEqual(plain);
    o.stop();
    // A queue that is full from the start.
    o = observe(Object.assign(new Collector(), { getByteBatchingStats: () => ({ pendingRecords: 1e9 }) }));
    expect(await script(o.signals)).toEqual(plain);
    await settle();
    expect(o.safe).toBeInstanceOf(SafeExporter);
    expect(o.safe.stats.dropped).toBeGreaterThan(50);
    expect(o.collector.events).toEqual([]);
  }, 20_000); // four whole calls: 1.3 s alone, more than 5 s on a busy computer
});

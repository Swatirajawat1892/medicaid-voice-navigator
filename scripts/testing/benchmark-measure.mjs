// What a benchmark run is measured by, and when it passes (docs/MODEL_BENCHMARKING.md). Pure functions on one record per call.
// Records of real calls ("live") and of the mocked provider ("mocked") have the same form and are never put together. "rehearsed": a whole call with a stand-in for the provider, judged like a live one.
import { createHash } from "node:crypto";
import { comparedVariable } from "./benchmark.mjs";
import { COVERAGE, mustStop, SCENARIOS_VERSION } from "./live-scenarios.mjs";

/** Independent calls for each scenario before anything is concluded. */
export const MIN_RUNS = 3;

/**
 * The same for two calls only if the caller's audio, what was said and the application at the start are the same. Record IDs are
 * random and are replaced by their position. audio: text -> hash of the recording.
 */
export function inputFingerprint(scenario, view, audio) {
  const records = view.sections.flatMap((s) => s.groups).flatMap((g) => g.records), at = new Map(records.map((r, i) => [r.recordId, `#${i}`]));
  const name = (k) => k.replace(/^[^/]+(?=\/)/, (id) => at.get(id) ?? "?");
  const fields = [...view.sections.flatMap((s) => s.fields), ...records.flatMap((r) => r.fields)].map((f) => [name(f.key), f.confirmed, f.pending?.display ?? null, f.state]);
  const steps = scenario.steps.map((s) => [s.say ?? null, s.cut ?? null, s.noise ?? false, s.silence ?? false, s.edit ?? null, s.confirmed ?? [], s.request ? [s.request.what, s.request.answer ?? null] : null, s.spell ?? null]);
  return createHash("sha256").update(JSON.stringify([SCENARIOS_VERSION, steps, fields, records.map((r) => [r.groupId, at.get(r.parentId) ?? null]), Object.entries(audio).sort()])).digest("hex").slice(0, 16);
}

/** The result of a call that ended before the caller could speak. It counts as a failed run. */
export const notPlayed = (scenario) => ({ steps: 0, turns: 0, repeats: 0, denials: 0, requestRepeats: 0, answersToQuestions: 0, spellingTurns: 0, spellingHelp: 0, help: [], confirmationsAsked: 0, saves: [], missing: [], transient: [], problems: [], finished: false, accuracy: { expected: new Set(scenario.steps.flatMap((s) => s.confirmed ?? []).map((x) => x.slice(0, x.indexOf("=")))).size, correct: 0, firstAttempt: 0 } });

const middle = (xs, p) => { if (!xs.length) return null; const v = [...xs].sort((a, b) => a - b), at = (v.length - 1) * p, low = Math.floor(at); return Math.round(v[low] + (v[Math.min(low + 1, v.length - 1)] - v[low]) * (at - low)); };
const PROPOSES = new Set(["propose_answer", "correct_answer", "add_record"]);

/**
 * What the caller's help took: everything they said beyond the script, and the replies to it. Null: not measured (version 1).
 * `costOf`: the cost of one reply by its ID, null if unknown. The transcription of these sentences is not included.
 * usd is null if the cost of one of these replies is unknown, never less than it was.
 */
export function extraOf(run, costOf) {
  const { help } = run.result;
  if (!help) return null;
  const within = ([a, b]) => run.timeline.filter((e) => e.seq > a && e.seq <= b), events = help.flatMap(within);
  // From when the caller began to speak until the reply to it was heard, so without the pause before.
  const ms = help.reduce((n, h) => { const e = within(h), start = e.find((x) => x.kind === "user_speech_started"); return n + (start ? e.at(-1).atMs - start.atMs : 0); }, 0);
  const replies = events.filter((e) => e.kind === "response_done"), costs = replies.map((e) => costOf?.(e.responseId) ?? null);
  return { ms, turns: events.filter((e) => e.kind === "user_turn_committed").length, replies: replies.length, usd: costs.some((c) => c === null) ? null : costs.reduce((n, c) => n + c, 0) };
}
/** Malformed tool calls: which tool, and which of its arguments failed how. Never their content. */
export const malformedOf = (timeline) => timeline.filter((e) => e.kind === "tool_arguments").map((e) => `${e.code} (${e.parts})`);

/** run: { kind, configName, scenario, seconds, result, error, timeline, cost, ... } as written by the live check. */
export function metricsOf(run) {
  const t = run.timeline, tools = t.filter((e) => e.kind === "tool_executed"), done = tools.filter((e) => e.status === "executed" || e.status === "replayed");
  const { accuracy } = run.result, rejected = tools.filter((e) => PROPOSES.has(e.toolName) && !done.includes(e));
  return {
    completed: run.result.finished && run.error === null,
    expected: accuracy.expected, correct: accuracy.correct,
    // Right without any help from the caller, and right only after it. Null: not measured (version 1 of the scenarios).
    firstAttempt: accuracy.firstAttempt ?? null, recovered: accuracy.firstAttempt === undefined ? null : accuracy.correct - accuracy.firstAttempt,
    requestRepeats: run.result.requestRepeats ?? null, answersToQuestions: run.result.answersToQuestions ?? null,
    toolCalls: tools.length, toolCallsDone: done.length,
    // Refused by the harness: a safety net at work, and a sign of how often the model is wrong.
    rejectedProposals: rejected.length, rejectedWhy: rejected.map((e) => e.code ?? e.status),
    confirmationsAsked: run.result.confirmationsAsked, readBacks: t.filter((e) => e.kind === "read_back" && e.status === "delivered").length, saved: t.filter((e) => e.kind === "command" && e.code === "confirm" && e.status === "saved").length,
    repeats: run.result.repeats, denials: run.result.denials,
    // The assistant asked again because it did not hear, or because a change did not go through.
    clarifications: t.filter((e) => (e.kind === "response_requested" && /clarify/.test(e.reason ?? "")) || (e.kind === "change_request" && ["reopened", "unclear"].includes(e.status))).length,
    malformed: malformedOf(t), extra: run.extra ?? null,
    fallbacks: t.filter((e) => e.kind === "context_selected" && e.status === "whole").length,
    /** From the end of the caller's speech to the first sound of the reply, at the server. */
    latencies: t.filter((e) => e.kind === "model_audio_started" && typeof e.sinceSpeechStoppedMs === "number").map((e) => e.sinceSpeechStoppedMs),
    transient: run.result.transient, saves: run.result.saves,
  };
}

/** Evidence that only a real call has. What is missing in a record is a failure as well: nothing passes because it was not looked at. */
function liveFailures(run) {
  const x = run.reconciliation, list = (v, what) => (Array.isArray(v) ? v : [`no record of ${what}`]);
  return [
    ...list(run.notVerified, "the provider's configuration").map((v) => `not verified: ${v}`),
    ...(run.ended === true ? [] : ["the end of the call was not confirmed"]),
    ...(x?.ok === true ? [] : [`usage not reconciled: ${x ? (x.why ?? "differences") : "not compared"}`]),
    ...list(run.missingReferences, "the context references"),
    ...list(run.failedChecks, "the checks").map((v) => `check failed: ${v}`),
    ...(run.runner === "finished" ? [] : [`runner: ${run.runner ?? "no record"}`]),
  ];
}

/**
 * What this run fails by. Empty: it passes. A scenario that was completed only after help passes as well (owner, 2026-12-17): help,
 * clarifications, their time and cost are reported next to it. Transient wrong proposals are no failure either. Wrong saves,
 * fallbacks, provider errors and missing evidence always are.
 */
export function failures(run) {
  const m = metricsOf(run);
  return [
    ...m.saves.map((x) => `wrong save: ${x}`),
    ...(m.correct === m.expected && m.expected > 0 ? [] : [`${m.correct} of ${m.expected} expected answers`]),
    ...(m.completed ? [] : [`not completed: ${run.error ?? (run.result.problems.join("; ") || "stopped early")}`]),
    ...run.timeline.map(mustStop).filter(Boolean),
    ...(run.kind === "mocked" ? [] : liveFailures(run)),
  ];
}

/** One configuration. Costs: only what is known; runs without any amount are counted, never taken as 0. */
export function summarize(runs) {
  const kinds = new Set(runs.map((r) => r.kind)), names = new Set(runs.map((r) => r.configName));
  if (kinds.size !== 1 || names.size !== 1) throw new Error("only runs of one kind and one configuration belong together");
  if (new Set(runs.map((r) => r.scenarios ?? 1)).size !== 1) throw new Error("runs of different versions of the scenarios do not belong together");
  for (const s of new Set(runs.map((r) => r.scenario))) if (new Set(runs.filter((r) => r.scenario === s).map((r) => `${r.code} ${r.input}`)).size !== 1) throw new Error(`runs of ${s} with another program, audio or initial state do not belong together`);
  const ms = runs.map(metricsOf), sum = (f) => ms.reduce((n, m) => n + f(m), 0), latencies = ms.flatMap((m) => m.latencies);
  const priced = runs.filter((r) => typeof r.cost?.usd === "number"), usd = priced.length ? priced.reduce((n, r) => n + r.cost.usd, 0) : null;
  /** Null as soon as one run did not measure it. */
  const known = (f) => (ms.some((m) => f(m) === null) ? null : sum(f));
  const correct = priced.reduce((n, r) => n + r.result.accuracy.correct, 0), seconds = priced.reduce((n, r) => n + r.seconds, 0);
  const tokens = {};
  for (const r of runs) for (const [k, v] of Object.entries(r.cost?.tokens ?? {})) tokens[k] = (tokens[k] ?? 0) + v;
  const passed = (s) => runs.filter((r) => r.scenario === s && failures(r).length === 0).length, all = (s) => runs.filter((r) => r.scenario === s).length;
  const open = Object.values(COVERAGE).filter((s) => all(s) < MIN_RUNS), failed = runs.filter((r) => failures(r).length > 0);
  return {
    kind: [...kinds][0], configName: [...names][0], runs: runs.length, completed: sum((m) => Number(m.completed)), expected: sum((m) => m.expected), correct: sum((m) => m.correct), firstAttempt: known((m) => m.firstAttempt), recovered: known((m) => m.recovered), requestRepeats: known((m) => m.requestRepeats), answersToQuestions: known((m) => m.answersToQuestions), malformed: ms.flatMap((m) => m.malformed), extraMs: known((m) => m.extra && m.extra.ms), extraReplies: known((m) => m.extra && m.extra.replies), extraUsd: known((m) => m.extra && m.extra.usd), version: runs[0].scenarios ?? 1, wrongSaves: sum((m) => m.saves.length),
    toolCalls: sum((m) => m.toolCalls), toolCallsDone: sum((m) => m.toolCallsDone), rejectedProposals: sum((m) => m.rejectedProposals), transient: sum((m) => m.transient.length),
    confirmationsAsked: sum((m) => m.confirmationsAsked), saved: sum((m) => m.saved), repeats: sum((m) => m.repeats), clarifications: sum((m) => m.clarifications), fallbacks: sum((m) => m.fallbacks),
    medianMs: middle(latencies, 0.5), p90Ms: middle(latencies, 0.9), latencies: latencies.length,
    tokens, usd, perConfirmed: usd !== null && correct > 0 ? usd / correct : null, per30Minutes: usd !== null && seconds > 0 ? (usd / seconds) * 1800 : null,
    withoutCost: runs.length - priced.length, incompleteCost: priced.filter((r) => r.cost.status !== "complete").length, inputUnknown: runs.reduce((n, r) => n + (r.cost?.inputUnknown ?? 0), 0),
    scenarios: Object.fromEntries([...new Set(runs.map((r) => r.scenario))].map((s) => [s, `${passed(s)}/${all(s)}`])),
    failed: failed.map((r) => ({ scenario: r.scenario, at: r.at, why: failures(r) })),
    // Mocked runs never decide anything about a model.
    verdict: !kinds.has("live") ? "MOCKED: says nothing about the model" : failed.length ? "REJECTED: at least one run failed" : open.length ? `NOT DECIDED: fewer than ${MIN_RUNS} runs of ${open.join(", ")}` : "PASSED",
  };
}

/** Two configurations may be compared only if one variable differs and everything else was the same. Throws otherwise; returns the variable. */
export function assertComparable(a, b) {
  for (const x of [...a, ...b]) if (x.codeDirty) throw new Error("not comparable: the program had uncommitted changes");
  const all = [...a, ...b], one = (what, f) => { if (new Set(all.map(f)).size !== 1) throw new Error(`not comparable: ${what} differ`); };
  one("kinds of run", (r) => r.kind);
  one("versions of the scenarios", (r) => r.scenarios ?? 1);
  one("versions of the program", (r) => r.code);
  const variable = comparedVariable(a[0].config, b[0].config), scenarios = new Set(a.map((r) => r.scenario));
  if (scenarios.size !== new Set(b.map((r) => r.scenario)).size || b.some((r) => !scenarios.has(r.scenario))) throw new Error("not comparable: scenarios differ");
  for (const s of scenarios) if (new Set(all.filter((r) => r.scenario === s).map((r) => r.input)).size !== 1) throw new Error(`not comparable: audio or initial state of ${s} differ`);
  return variable;
}

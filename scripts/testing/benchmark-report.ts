// The results of the model benchmark (docs/MODEL_BENCHMARKING.md). Starts nothing and costs nothing.
// Usage: npm run benchmark:report   records of LIVE calls in .smoke/benchmark
//        npm run benchmark:mock     the same measures with a MOCKED provider, and expected costs by ARITHMETIC
import { DEFAULT_PRICES } from "../../src/cost/pricing";
import { money } from "../../src/cost/report";
import { expectedUsd, mockedRun, secondsOf } from "../../tests/context/mocked-run";
import { COMPARISONS, configOf, CONFIGS, ORDER, reservePerMinute } from "./benchmark.mjs";
import { assertComparable, type Run, summarize } from "./benchmark-measure.mjs";
import { loadRuns } from "./benchmark-store.mjs";
import { COVERAGE, SCENARIOS } from "./live-scenarios.mjs";

type Name = keyof typeof SCENARIOS;
const names = Object.values(COVERAGE) as Name[], percent = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(0)}% (${a}/${b})` : "-");
function show(runs: readonly Run[]) {
  const s = summarize(runs), incomplete = s.withoutCost + s.incompleteCost, note = incomplete ? ` (INCOMPLETE: ${s.incompleteCost} of ${s.runs} calls partly known, ${s.withoutCost} unknown; unknown is not zero)` : "";
  const row = (k: string, v: string | number) => console.log(`  ${k.padEnd(36)} ${v}`);
  console.log(`\n${s.kind.toUpperCase()}: ${s.configName}, ${s.runs} calls, scenarios version ${s.version}: ${s.verdict}`);
  row("confirmed answers right", percent(s.correct, s.expected)); row("  at the first attempt", s.firstAttempt === null ? "not measured" : percent(s.firstAttempt, s.expected)); row("  only after help from the caller", s.recovered ?? "not measured"); row("malformed tool calls", s.malformed.length ? s.malformed.join("; ") : s.version > 1 ? "none" : "not recorded"); row("requests repeated / questions answered", `${s.requestRepeats ?? "not measured"} / ${s.answersToQuestions ?? "not measured"}`); row("wrong, duplicate or unconfirmed saves", s.wrongSaves); row("scenarios completed", percent(s.completed, s.runs)); row("passed by scenario", Object.entries(s.scenarios).map(([k, v]) => `${k} ${v}`).join(", "));
  row("tool calls that succeeded", percent(s.toolCallsDone, s.toolCalls)); row("proposals refused by the harness", s.rejectedProposals); row("transient wrong proposals, not saved", s.transient);
  row("confirmations asked / answers saved", `${s.confirmationsAsked} / ${s.saved}`); row("repetitions / clarifications", `${s.repeats} / ${s.clarifications}`); row("context fallbacks", s.fallbacks);
  if (s.kind === "mocked") return;
  row("help: time / replies", s.extraMs === null ? "not measured" : `${(s.extraMs / 1000).toFixed(1)} s / ${s.extraReplies}`); row("help: cost, without transcription", s.extraUsd === null ? (s.extraMs === null ? "not measured" : "unknown") : `$${s.extraUsd.toFixed(4)}`);
  row("first sound of a reply, median / p90", s.latencies ? `${s.medianMs} / ${s.p90Ms} ms (${s.latencies} replies)` : "-");
  row("tokens", Object.entries(s.tokens).map(([k, v]) => `${k} ${v}`).join(", ") || "unknown"); row("replies with unknown input", s.inputUnknown);
  row("cost, estimate", `${money(s.usd)}${note}`); row("  per confirmed answer", `${money(s.perConfirmed)}${note}`); row("  projected to 30 minutes", `${money(s.per30Minutes)}${note}`);
  for (const f of s.failed) console.log(`  FAILED ${f.scenario} ${f.at}: ${f.why.join("; ")}`);
}

if (process.argv.includes("--mock")) {
  console.log("MOCKED provider and a scripted model that does everything right. Shows that server, scenarios and measures work. Says NOTHING about any real model.");
  const played = await Promise.all(names.map((n) => mockedRun("mini-minimal", n)));
  show(played.map((p) => p.run));
  console.log("\nARITHMETIC, not measured: dollars per call from the mocked calls' tokens at list prices. Nothing cached; without reasoning and repetitions.\nIn brackets: what is reserved from the budget. Effort is not included: how many tokens it needs is unknown.");
  // A model costs the same with every effort here, so one column for each model and context.
  const columns = ["mini-minimal", "mini-minimal:full", "large-low", "today"];
  console.log(`  ${"".padEnd(14)}${["Mini, bounded", "Mini, full", "2.1, bounded", "2.1, full"].map((c) => c.padStart(18)).join("")}`);
  const total = columns.map(() => [0, 0] as [number, number]), seconds = names.reduce((n, s) => n + secondsOf(s), 0);
  for (const n of names) {
    const cells = [];
    for (const [i, c] of columns.entries()) { const { model } = configOf(c)!, usd = expectedUsd((await mockedRun(c, n)).played.t, model), most = SCENARIOS[n].minutes * reservePerMinute(model, DEFAULT_PRICES); total[i]![0] += usd; total[i]![1] += most; cells.push(`$${usd.toFixed(3)} ($${most.toFixed(2)})`); }
    console.log(`  ${n.padEnd(14)}${cells.map((x) => x.padStart(18)).join("")}`);
  }
  console.log(`  ${"all, once".padEnd(14)}${total.map(([a, b]) => `$${a.toFixed(2)} ($${b.toFixed(2)})`.padStart(18)).join("")}`);
  console.log(`  ${"30 minutes".padEnd(14)}${total.map(([a]) => `$${((a / seconds) * 1800).toFixed(2)}`.padStart(18)).join("")}`);
} else {
  const runs = loadRuns();
  if (!runs.length) console.log("No LIVE benchmark calls have been made. There are no results. Free checks: npm run benchmark:mock");
  const groups = new Map<string, Run[]>();
  for (const r of runs) { const k = `${r.configName} ${r.code}`; groups.set(k, [...(groups.get(k) ?? []), r]); }
  const order = [...ORDER, ...Object.keys(CONFIGS)], rank = (r: Run) => order.indexOf(r.configName.split(":")[0]!);
  for (const g of [...groups.values()].sort((a, b) => rank(a[0]!) - rank(b[0]!))) { if (groups.size > new Set(runs.map((r) => r.configName)).size) console.log(`\nprogram ${g[0]!.code}:`); show(g); }
  for (const [x, y] of COMPARISONS) {
    const a = runs.filter((r) => r.configName === x), b = runs.filter((r) => r.configName === y);
    if (!a.length || !b.length) continue;
    try { console.log(`\n${x} and ${y} differ only in: ${assertComparable(a, b)}`); } catch (e) { console.log(`\n${x} and ${y}: ${(e as Error).message}`); }
  }
}

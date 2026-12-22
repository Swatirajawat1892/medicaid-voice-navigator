// Prints estimated costs and the application's own metrics from the running Mastra server. Only reads. Studio's Metrics page only shows Mastra's automatic ones.
// Usage: npm run obs:report [-- --hours=24] [--cost] [--calls] [--sessions-per-month=100] [--session=ID|latest]
//   --calls: one line per call, your own calls apart from automated tests.
//   --cost: costs only. --session: one call in detail, also one recorded before costs were.
import { analyse, analysisText, repliesFrom, whatIf } from "../../src/cost/analysis";
import { paidLedgerFile, readLedger } from "../../src/cost/budget";
import { loadPrices } from "../../src/cost/pricing";
import { callsTable, costReport, money, paidTestUsd, sessionFrom } from "../../src/cost/report";
import { METRICS, type MetricName } from "../../src/observability/metrics";

const api = `${process.env.MASTRA_BASE_URL ?? "http://localhost:4111"}/api/observability`, base = `${api}/metrics`;
const option = (name: string, fallback: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const positive = (name: string, fallback: number) => { const n = Number(option(name, String(fallback))); if (!Number.isFinite(n) || n <= 0) { console.error(`--${name} must be a number above 0.`); process.exit(2); } return n; };
const hours = positive("hours", 24), perMonth = positive("sessions-per-month", 100), only = option("session", "");
const since = new Date(Date.now() - hours * 3_600_000);
const filters = { timestamp: { start: since.toISOString() } };
type Span = Parameters<typeof repliesFrom>[0][number] & { traceId: string; endedAt?: string | null };
async function traces(query: Record<string, string>): Promise<Span[]> {
  const all: Span[] = [];
  for (let page = 0; ; page++) {
    const r = await fetch(`${api}/traces?${new URLSearchParams({ ...query, page: String(page), perPage: "100" })}`);
    if (!r.ok) throw new Error(`traces: HTTP ${r.status}`);
    const j = (await r.json()) as { spans: Span[]; pagination: { hasMore: boolean } };
    all.push(...j.spans);
    if (!j.pagination.hasMore) return all;
  }
}
const sessions = async () => (await traces({ spanType: "generic", startedAt: JSON.stringify(filters.timestamp) })).filter((s) => s.name === "voice.session");
async function oneCall(id: string): Promise<void> {
  const all = await sessions(), session = id === "latest" ? all.sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0] : all.find((s) => s.metadata?.sessionId === id);
  if (!session) throw new Error(`no such session in the last ${hours} hours`);
  const info = sessionFrom(session), prices = loadPrices(), spans: Span[] = [];
  for (const t of await traces({ sessionId: info.sessionId })) {
    const r = await fetch(`${api}/traces/${t.traceId}`);
    if (!r.ok) throw new Error(`trace: HTTP ${r.status}`);
    spans.push(...((await r.json()) as { spans: Span[] }).spans);
  }
  const replies = repliesFrom(spans), mini = "gpt-realtime-2.1-mini";
  console.log(`Session ${info.sessionId}, ${info.model}, ${((info.durationMs ?? 0) / 60_000).toFixed(1)} min, prices of ${prices.version}\n${analysisText(analyse(prices, info.model, replies))}`);
  console.log(`What if, by arithmetic only (nothing was tested):\n  only the latest turn instead of the history: ${money(whatIf(prices, info.model, replies, { latestTurnOnly: true }))}\n  same tokens on ${mini}: ${money(whatIf(prices, mini, replies))}\n  both: ${money(whatIf(prices, mini, replies, { latestTurnOnly: true }))}`);
}
async function post<T>(path: string, body: unknown): Promise<T> {
  const r = await fetch(`${base}/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  return (await r.json()) as T;
}
const aggregate = async (name: string, aggregation: string) => (await post<{ value: number | null }>("aggregate", { name: [name], aggregation, filters })).value;
const round = (n: number | null, digits = 2) => (n === null ? "-" : String(Math.round(n * 10 ** digits) / 10 ** digits));

try {
  if (only) {
    await oneCall(only);
    process.exit(0);
  }
  if (process.argv.includes("--calls")) {
    console.log(`CALLS, last ${hours} hours. ESTIMATES from list prices and the provider's token counts, not the bill.\n${callsTable((await sessions()).map(sessionFrom))}`);
    process.exit(0);
  }
  console.log(`${costReport((await sessions()).map(sessionFrom), { title: `COST OF VOICE SESSIONS, last ${hours} hours`, sessionsPerMonth: perMonth, paidTests: paidTestUsd(readLedger(paidLedgerFile()), since) })}\n`);
  if (process.argv.includes("--cost")) process.exit(0);
  console.log(`Last ${hours} hours. SYNTHETIC data. Observed values, not targets; small samples say nothing about p95.\n`);
  for (const [name, m] of Object.entries(METRICS) as [MetricName, (typeof METRICS)[MetricName]][]) {
    const count = await aggregate(name, "count");
    if (!count) continue;
    if (m.unit === "count" || m.unit === "tokens") {
      console.log(`${name}: ${round(await aggregate(name, "sum"))}`);
      if (m.labels.length) {
        const { groups } = await post<{ groups: { dimensions: Record<string, string | null>; value: number }[] }>("breakdown", { name: [name], groupBy: [...m.labels], aggregation: "sum", filters });
        for (const g of groups) console.log(`    ${round(g.value).padStart(6)}  ${Object.entries(g.dimensions).filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join(" ")}`);
      }
    } else {
      const { series } = await post<{ series: { percentile: number; points: { value: number }[] }[] }>("percentiles", { name, percentiles: [0.5, 0.95], interval: "1d", filters });
      const digits = m.unit === "usd" ? 5 : 2, p = (x: number) => round(series.find((s) => s.percentile === x)?.points.at(-1)?.value ?? null, digits);
      console.log(`${name} (${m.unit}): n=${count} average=${round(await aggregate(name, "avg"), digits)} median=${p(0.5)} p95=${p(0.95)} max=${round(await aggregate(name, "max"), digits)}`);
    }
  }
} catch (e) {
  console.error(`No report: ${(e as Error).message}. Is the Mastra server running with OBSERVABILITY=on?`);
  process.exitCode = 1;
}

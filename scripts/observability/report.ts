// Prints the application's own metrics from the running Mastra server. Studio's Metrics page only shows Mastra's automatic ones.
// Usage: npm run obs:report [-- --hours=24]
import { METRICS, type MetricName } from "../../src/observability/metrics";

const base = `${process.env.MASTRA_BASE_URL ?? "http://localhost:4111"}/api/observability/metrics`;
const hours = Number((process.argv.find((a) => a.startsWith("--hours=")) ?? "--hours=24").split("=")[1]);
const filters = { timestamp: { start: new Date(Date.now() - hours * 3_600_000).toISOString() } };
async function post<T>(path: string, body: unknown): Promise<T> {
  const r = await fetch(`${base}/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  return (await r.json()) as T;
}
const aggregate = async (name: string, aggregation: string) => (await post<{ value: number | null }>("aggregate", { name: [name], aggregation, filters })).value;
const round = (n: number | null) => (n === null ? "-" : String(Math.round(n * 100) / 100));

try {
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
      const p = (x: number) => round(series.find((s) => s.percentile === x)?.points.at(-1)?.value ?? null);
      console.log(`${name} (${m.unit}): n=${count} average=${round(await aggregate(name, "avg"))} median=${p(0.5)} p95=${p(0.95)} max=${round(await aggregate(name, "max"))}`);
    }
  }
} catch (e) {
  console.error(`No report: ${(e as Error).message}. Is the Mastra server running with OBSERVABILITY=on?`);
  process.exitCode = 1;
}

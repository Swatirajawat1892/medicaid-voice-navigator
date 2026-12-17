import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { analyse, LATEST_TURN, repliesFrom, whatIf } from "@/cost/analysis";
import { EXAMPLE_SESSIONS, exampleReport } from "@/cost/example";
import { DEFAULT_PRICES } from "@/cost/pricing";
import { completedApplications, costReport, groupOf, money, percentile, sessionFrom } from "@/cost/report";

/** TASK-COST-001. Invented sessions. */
const human = EXAMPLE_SESSIONS.filter((s) => s.traffic === "human");

describe("the cost report", () => {
  it("leaves sessions without an amount out of every average, and says so", () => {
    const g = groupOf(human);
    expect(g).toMatchObject({ sessions: 4, priced: 3, unpriced: 1, partial: 1, totalUsd: 4.5, averageUsd: 1.5, p50Usd: 1.5, confirmedFields: 45, perConfirmedFieldUsd: 0.1, perMinuteUsd: 0.15 });
    expect(g.p90Usd).toBeCloseTo(1.9, 10);
    expect(g.cacheShare).toBeCloseTo(0.2, 10);
  });
  it("adds all calls of an application that was completed", () => {
    expect(completedApplications(human)).toEqual({ completed: 1, priced: 1, averageUsd: 3, incomplete: false });
    // One of its calls has no amount: then the application has none either.
    expect(completedApplications([{ ...human[0]!, usd: null, status: "unknown" }, human[1]!])).toMatchObject({ completed: 1, priced: 0, averageUsd: null });
  });
  it("keeps people and tests apart", () => {
    const text = exampleReport();
    expect(text).toContain("PEOPLE: 4 sessions");
    expect(text).toContain("AUTOMATED TESTS (synthetic caller): 2 sessions");
    expect(text).toContain("model gpt-realtime-2.1-mini: $0.20 in 1");
    expect(text).toContain("100 such sessions a month = $150.00 (incomplete)");
  });
  it("never shows an unknown amount as zero", () => {
    expect(money(null)).toBe("unknown");
    const text = costReport([{ ...human[3]! }], { title: "x", sessionsPerMonth: 10 });
    expect(text).toContain("without any amount: 1");
    expect(text).not.toContain("$0");
    expect(groupOf([])).toMatchObject({ totalUsd: null, averageUsd: null, perMinuteUsd: null });
    expect(costReport([], { title: "x", sessionsPerMonth: 10 })).toContain("No voice sessions");
  });
  it("reads a session that was recorded before costs were as not measured", () => {
    expect(sessionFrom({ startedAt: "2026-12-17T05:00:00Z", endedAt: "2026-12-17T05:10:00Z", metadata: { sessionId: "vs_1", model: "gpt-realtime-2.1", responses: 5 } })).toMatchObject({ status: "not_measured", usd: null, traffic: "unlabelled", durationMs: 600_000 });
  });
  it("shows a range where the split was assumed, and claims no bound where something is missing", () => {
    const s = sessionFrom({ startedAt: "2026-12-17T05:00:00Z", metadata: { costStatus: "uncertain", costMicroUsd: 2_000_000, costLowMicroUsd: 1_000_000, costHighMicroUsd: 4_000_000, traffic: "human", durationMs: 60_000 } });
    const text = costReport([s, human[0]!], { title: "x", sessionsPerMonth: 1 });
    expect(text).toContain("total between $2.00 and $5.00");
    expect(groupOf([s, human[2]!]).range).toBeNull();
    expect(exampleReport()).not.toMatch(/or more|lower bound/);
  });
  it("finds percentiles between values", () => {
    expect([percentile([], 0.5), percentile([3], 0.9), percentile([1, 2], 0.5), percentile([4, 1, 3, 2], 0.5)]).toEqual([null, 3, 1.5, 2.5]);
  });
  it("has an up-to-date example, marked as invented", () => {
    const file = readFileSync("docs/examples/cost-report-example.txt", "utf8");
    expect(file.replace(/\r\n/g, "\n")).toBe(`${exampleReport()}\n`);
    expect(file.startsWith("EXAMPLE WITH INVENTED NUMBERS")).toBe(true);
  });
});

describe("the analysis of one call", () => {
  const at = (s: number) => new Date(Date.UTC(2026, 0, 1) + s * 1000).toISOString();
  const reply = (id: string, s: number, text: number, audio: number, cacheRead: number, m = {}) => ({ spanId: id, parentSpanId: "turn", name: "realtime.response", startedAt: at(s), metadata: { status: "completed", trigger: "turn", ...m }, attributes: { resultType: "response_generation", usage: { inputTokens: text + audio + cacheRead, outputTokens: 100, inputDetails: { text, audio, cacheRead }, outputDetails: { text: 0, audio: 100 } } } });
  const spans = [
    { spanId: "p", parentSpanId: "turn", name: "harness.plan_reply", startedAt: at(0), metadata: {} }, { spanId: "c", parentSpanId: "p", name: "context.build", startedAt: at(0), metadata: { step: "confirm" } },
    reply("a", 1, 400, 0, 100), reply("a", 1, 400, 0, 100), reply("b", 400, 2000, 1000, 0),
  ];
  it("prices recorded token counts, each span once", () => {
    const a = analyse(DEFAULT_PRICES, "gpt-realtime-2.1", repliesFrom(spans));
    expect(a.all).toMatchObject({ replies: 2, unpriced: 0, inputTokens: 3500, cachedTokens: 100 });
    expect(a.all.usd).toBeCloseTo((400 * 4 + 100 * 0.4 + 100 * 64 + 2000 * 4 + 1000 * 32 + 100 * 64) / 1e6, 12);
    expect(a.withHistory.replies).toBe(1);
    expect(a.byCategory).toHaveProperty("read_back");
    expect(a.overTime.map((t) => [t.fromMinute, t.averageHistoryInput])).toEqual([[0, null], [5, 3000]]);
  });
  it("changes only replies with history in the what-if", () => {
    const r = repliesFrom(spans), now = whatIf(DEFAULT_PRICES, "gpt-realtime-2.1", r), less = whatIf(DEFAULT_PRICES, "gpt-realtime-2.1", r, { latestTurnOnly: true });
    expect(now - less).toBeCloseTo((2000 * 4 + 1000 * 32 - LATEST_TURN.text * 4 - LATEST_TURN.audio * 32) / 1e6, 12);
  });
});

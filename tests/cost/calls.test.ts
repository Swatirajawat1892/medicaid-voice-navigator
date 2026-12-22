import { describe, expect, it } from "vitest";
import { callsTable, sessionFrom } from "@/cost/report";

/** The demo's list of calls: one line each, your own calls apart from automated tests. SYNTHETIC values. */
const span = (o: Record<string, unknown>, startedAt = "2026-12-22T10:00:00.000Z") => ({ startedAt, metadata: { sessionId: "s", model: "gpt-realtime-2.1-mini", reasoningEffort: "minimal", contextMode: "bounded", costStatus: "complete", costMicroUsd: 52_700, durationMs: 185_000, responses: 22, failed: 0, providerErrors: 1, latencyP50Ms: 1292, latencyP90Ms: 2260, inputTextTokens: 9108, inputTextCachedTokens: 5184, inputAudioTokens: 12, inputAudioCachedTokens: 0, outputTextTokens: 955, outputAudioTokens: 1977, ...o } });

describe("calls, one line each", () => {
  it("shows configuration, replies, errors, latency, tokens and cost, people first and apart", () => {
    const text = callsTable([sessionFrom(span({ traffic: "synthetic" })), sessionFrom(span({ traffic: "human", model: "gpt-realtime-2.1", reasoningEffort: undefined, contextMode: "full" }, "2026-12-22T11:00:00.000Z"))]);
    const [people, tests] = text.split("AUTOMATED TESTS");
    expect(people).toContain("PEOPLE (your own calls): 1 call");
    expect(people).toMatch(/gpt-realtime-2\.1, full/);
    expect(tests).toMatch(/gpt-realtime-2\.1-mini, minimal, bounded\s+22\s+1\s+1292\/2260 ms\s+14304\/2932\s+\$0\.05/);
  });
  it("never shows an unknown cost as zero", () => {
    expect(callsTable([sessionFrom(span({ traffic: "human", costStatus: undefined, costMicroUsd: undefined }))])).toMatch(/unknown$/m);
  });
  it("says so when there are no calls", () => expect(callsTable([])).toBe("No voice sessions in this period."));
});

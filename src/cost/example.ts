import type { Traffic } from "./ledger";
import { costReport, type SessionCost } from "./report";

/** INVENTED numbers, to show the report. No call, person or bill is behind them. */
const call = (n: number, traffic: Traffic, usd: number | null, o: Partial<SessionCost> = {}): SessionCost => ({
  sessionId: `example_${n}`, startedAt: `2026-01-0${n}T10:00:00.000Z`, durationMs: 600_000, model: "gpt-realtime-2.1", traffic, status: usd === null ? "unknown" : "complete", usd,
  transcriptionUsd: usd === null ? null : 0.02, cancelledUsd: usd === null ? null : 0.01, responses: 60, cancelled: 2, recoveries: 1, confirmations: 15, confirmedFields: 15, reachedEnd: false, applicationRef: `app_${String(n).repeat(16)}`,
  cacheHitPercent: 20, pricesVersion: "2026-12-17", tokens: { input_text: 60_000, input_text_cached: 20_000, input_audio: 20_000, input_audio_cached: 0, output_text: 2_000, output_audio: 6_000 }, ...o,
});
const sameApplication = { applicationRef: "app_1111111111111111" };
export const EXAMPLE_SESSIONS: readonly SessionCost[] = [
  call(1, "human", 1), call(2, "human", 2, { ...sameApplication, reachedEnd: true }), call(3, "human", 1.5, { status: "partial" }), call(4, "human", null),
  call(5, "synthetic", 0.4, { durationMs: 180_000 }), call(6, "synthetic", 0.2, { durationMs: 120_000, model: "gpt-realtime-2.1-mini" }),
];
export const exampleReport = () => costReport(EXAMPLE_SESSIONS, { title: "EXAMPLE WITH INVENTED NUMBERS. Synthetic data, not measured.", sessionsPerMonth: 100, paidTests: { synthetic_caller: 0.01, assistant_and_transcription: 0.55, evaluation: 0.1 } });

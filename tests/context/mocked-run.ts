import { createHash } from "node:crypto";
import { DEFAULT_PRICES, estimate } from "@/cost/pricing";
import { configOf } from "../../scripts/testing/benchmark.mjs";
import { extraOf, inputFingerprint, type Run } from "../../scripts/testing/benchmark-measure.mjs";
import { SCENARIOS, SCENARIOS_VERSION, spellingPhrases } from "../../scripts/testing/live-scenarios.mjs";
import { play, type Played } from "./play";
import type { SimulatedCall } from "./simulated-call";

/** A record like that of a live call, from the MOCKED provider. Never saved next to live ones. */
export async function mockedRun(configName: string, scenario: keyof typeof SCENARIOS, o: Parameters<typeof play>[1] = {}): Promise<{ run: Run; played: Played }> {
  const config = configOf(configName)!, played = await play(SCENARIOS[scenario], { context: config.context, ...o });
  const timeline = (played.t.c as unknown as { timeline: Run["timeline"] }).timeline;
  // Without recordings: the sentence stands for its audio.
  const audio = Object.fromEntries(SCENARIOS[scenario].steps.flatMap((s) => [s.say, s.cut, s.request?.answer, ...(s.spell ? spellingPhrases(s.spell.name) : [])]).filter((x) => x !== undefined).map((x) => [x, createHash("sha256").update(x).digest("hex")]));
  return { played, run: { extra: extraOf({ result: played.result, timeline }), kind: "mocked", scenarios: SCENARIOS_VERSION, configName, config, scenario, at: "mocked", code: "mocked", codeDirty: false, input: inputFingerprint(SCENARIOS[scenario], played.before, audio), seconds: secondsOf(scenario), result: played.result, error: played.error, timeline, notVerified: [], ended: true, cost: null } };
}
/** As long as the time limits assume: 14 seconds for each step and for the greeting. */
export const secondsOf = (scenario: keyof typeof SCENARIOS) => SCENARIOS[scenario].steps.length * 14 + 14;

/**
 * ARITHMETIC, not a measurement: what the mocked call's tokens would cost at a model's list prices. Assumes that nothing comes from the
 * cache (too high), no reasoning tokens and no repetitions (too low). Speech: 20 tokens a second for the assistant and 10 for the caller,
 * 2.5 words a second. Transcription: the same audio at the price of gpt-4o-transcribe.
 */
export function expectedUsd(t: SimulatedCall, model: string): number {
  const usage = (o: Partial<Parameters<typeof estimate>[2] & object>) => ({ inputTokens: 0, inputText: 0, inputAudio: 0, cached: 0, cachedAudio: 0, outputTokens: 0, outputText: 0, outputAudio: 0, ...o });
  const usd = (m: string, u: ReturnType<typeof usage>) => estimate(DEFAULT_PRICES, m, { ...u, inputTokens: u.inputText + u.inputAudio, outputTokens: u.outputText + u.outputAudio }).usd ?? 0;
  const words = (s: string) => s.split(/\s+/).length, sum = (kind: string, f: (i: SimulatedCall["items"][number]) => number) => t.items.filter((i) => i.kind === kind).reduce((n, i) => n + f(i), 0);
  const input = t.requests.reduce((n, r) => n + usd(model, usage({ inputText: r.inputText, inputAudio: r.inputAudio })), 0);
  // The assistant's words are reported as text as well.
  const output = usd(model, usage({ outputAudio: sum("assistant", (i) => Math.ceil((words(i.said ?? "") / 2.5) * 20)), outputText: sum("assistant", (i) => i.text) + sum("call", (i) => i.text) }));
  return input + output + usd("gpt-4o-transcribe", usage({ inputAudio: sum("user", (i) => i.audio), outputText: sum("user", (i) => Math.ceil(words(i.said ?? "") * 1.5)) }));
}

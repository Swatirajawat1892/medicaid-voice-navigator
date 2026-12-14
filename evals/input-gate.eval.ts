/**
 * TASK-002.2 input-handling evaluation over REAL OpenAI Realtime sessions
 * (WebSocket transport), driving the REAL VoiceSessionController, executor and
 * session config. Identical synthetic fixtures for every configuration.
 *
 * Differences from the browser app (documented): WebSocket instead of WebRTC
 * (no browser echo cancellation / noise suppression / AGC, no
 * output_audio_buffer events), text output instead of audio (cheaper; same
 * instructions and tools). Read-backs therefore never count as delivered, so
 * confirmations cannot happen here; they are covered by unit tests and the
 * browser smoke test.
 *
 * Fixtures are SYNTHETIC (TTS of fictional text, TTS "toddler babble",
 * programmatic noise). No recordings of real people.
 *
 * Run: node --env-file=.env scripts/run-vitest.mjs run --config vitest.eval.config.ts
 * Env: EVAL_REPS (default 1), EVAL_CONFIGS (comma list), EVAL_CONCURRENCY (default 6).
 * Output: .smoke/input-gate-eval.json (git-ignored; contains synthetic transcripts only).
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import WebSocket from "ws";
import { listWritableFields } from "@/core/form-engine/field-catalog";
import { createExecutor } from "@/core/harness/executor";
import { InMemoryApplicationStateRepository } from "@/core/state/in-memory-repository";
import type { TrustedScope } from "@/core/state/types";
import { assessTranscript } from "@/core/transcript/quality";
import { buildRealtimeSession, type VoiceConfig } from "@/integrations/realtime/session-config";
import { VoiceSessionController } from "@/integrations/realtime/voice-session-controller";

const KEY = process.env.OPENAI_API_KEY ?? "";
const RATE = 24000;
const MODEL = "gpt-realtime-2.1";

type Label = "noise" | "intentional";
interface Fixture {
  id: string;
  label: Label;
  /** clip names or silence in ms */
  seq: (string | number)[];
  /** expected proposed name, if any */
  name?: string;
  /** number of intentional segments expected to be answered */
  intentional?: number;
}

const FIXTURES: Fixture[] = [
  { id: "silence", label: "noise", seq: [4000] },
  { id: "room_noise", label: "noise", seq: ["noise"] },
  { id: "child_babble", label: "noise", seq: ["babble"] },
  { id: "child_babble_far", label: "noise", seq: ["babble_far"] },
  { id: "child_babble_2", label: "noise", seq: ["babble2"] },
  { id: "bg_conversation", label: "noise", seq: ["bgconvo"] },
  { id: "bg_affirmative", label: "noise", seq: ["bgyes"] },
  { id: "bg_tv_name", label: "noise", seq: ["tvname"] },
  { id: "hesitation_only", label: "noise", seq: ["hesitation"] },
  { id: "noise_x3", label: "noise", seq: ["babble", 1500, "bgconvo", 1500, "babble2"] },
  { id: "intro_lets_start", label: "intentional", seq: ["letsstart"], intentional: 1 },
  { id: "name_clean", label: "intentional", seq: ["name"], name: "Maria", intentional: 1 },
  { id: "name_over_babble", label: "intentional", seq: ["name_over_babble"], name: "Maria", intentional: 1 },
  { id: "short_yes", label: "intentional", seq: ["yes"], intentional: 1 },
  { id: "short_no", label: "intentional", seq: ["no"], intentional: 1 },
  { id: "babble_then_name", label: "intentional", seq: ["babble", 1500, "name"], name: "Maria", intentional: 1 },
  // The user speaks first (level reference), then background speech: tests the distance heuristic.
  { id: "start_then_bg_affirmative", label: "intentional", seq: ["letsstart", 2500, "bgyes"], intentional: 1 },
  { id: "start_then_bg_tv_name", label: "intentional", seq: ["letsstart", 2500, "tvname"], intentional: 1 },
  { id: "start_then_bg_conversation", label: "intentional", seq: ["letsstart", 2500, "bgconvo"], intentional: 1 },
];

const base = { model: MODEL, voice: "marin", turnDetection: "server_vad" as const };
const NEW_VAD = { vadThreshold: 0.75, vadSilenceMs: 700, vadPrefixMs: 300 };
const CONFIGS: Record<string, VoiceConfig> = {
  // TASK-002 as shipped: mini transcription, no prompt, provider VAD defaults, no noise reduction, VAD-driven responses.
  "T002": { ...base, transcriptionModel: "gpt-4o-mini-transcribe", transcriptionPrompt: false, noiseReduction: "off", inputGate: false },
  // TASK-002.1 as shipped.
  "T002.1": { ...base, transcriptionModel: "gpt-4o-transcribe", noiseReduction: "off", inputGate: false },
  // Preprocessing only (no gate).
  "vad075+far": { ...base, transcriptionModel: "gpt-4o-transcribe", ...NEW_VAD, noiseReduction: "far_field", inputGate: false },
  // TASK-002.2 default.
  "T002.2": { ...base, transcriptionModel: "gpt-4o-transcribe", ...NEW_VAD, noiseReduction: "far_field", inputGate: true },
  "T002.2+near": { ...base, transcriptionModel: "gpt-4o-transcribe", ...NEW_VAD, noiseReduction: "near_field", inputGate: true },
  "T002.2+nr_off": { ...base, transcriptionModel: "gpt-4o-transcribe", ...NEW_VAD, noiseReduction: "off", inputGate: true },
  "T002.2-prompt": { ...base, transcriptionModel: "gpt-4o-transcribe", transcriptionPrompt: false, ...NEW_VAD, noiseReduction: "far_field", inputGate: true },
};

function pcmFromWav(buf: Buffer): Int16Array {
  let o = 12;
  while (o < buf.length) {
    const id = buf.toString("ascii", o, o + 4);
    const size = buf.readUInt32LE(o + 4);
    if (id === "data") {
      const len = Math.min(size, buf.length - o - 8);
      return new Int16Array(buf.buffer.slice(buf.byteOffset + o + 8, buf.byteOffset + o + 8 + len - (len % 2)));
    }
    o += 8 + size;
  }
  throw new Error("no data chunk");
}
/** Real microphones always carry a noise floor (~ -54 dBFS). */
const floor = (n: number) => Int16Array.from({ length: n }, () => Math.round((Math.random() * 2 - 1) * 65));
async function buildAudio(f: Fixture): Promise<Int16Array> {
  const parts: Int16Array[] = [floor(RATE * 0.5)];
  for (const s of f.seq) parts.push(typeof s === "number" ? floor(Math.round((RATE * s) / 1000)) : pcmFromWav(await readFile(`.smoke/clips/${s}.wav`)));
  parts.push(floor(RATE * 3));
  const out = new Int16Array(parts.reduce((n, p) => n + p.length, 0));
  let off = 0;
  for (const p of parts) {
    for (let i = 0; i < p.length; i++) out[off + i] = Math.max(-32768, Math.min(32767, p[i]! + (Math.random() * 2 - 1) * 65));
    off += p.length;
  }
  return out;
}

/** Browser-equivalent level: 90th percentile of 50 ms frame dBFS over the VAD segment. */
function segmentLevel(pcm: Int16Array, startMs: number, endMs: number): number | null {
  const frame = RATE / 20;
  const a = Math.max(0, Math.floor((startMs * RATE) / 1000));
  const b = Math.min(pcm.length, Math.floor((endMs * RATE) / 1000));
  const dbs: number[] = [];
  for (let i = a; i + frame <= b; i += frame) {
    let sum = 0;
    for (let j = i; j < i + frame; j++) sum += (pcm[j]! / 32768) ** 2;
    const rms = Math.sqrt(sum / frame);
    dbs.push(rms > 0 ? 20 * Math.log10(rms) : -120);
  }
  if (dbs.length < 3) return null;
  dbs.sort((x, y) => x - y);
  return Math.round(dbs[Math.floor(dbs.length * 0.9)]! * 10) / 10;
}

interface RunResult {
  config: string;
  fixture: string;
  label: Label;
  rep: number;
  commits: number;
  accepted: number;
  rejected: string[];
  levels: (number | null)[];
  responses: number;
  assistantText: string[];
  transcripts: string[];
  proposals: { value: string; code: string | null }[];
  proposedValue: string | null;
  confirmed: boolean;
  /** committed -> response.created for the first answered user turn (ms) */
  commitToResponseMs: number | null;
  errors: string[];
}

const GREETING = "Hello, I'm an AI assistant. This is a demo with fictional data. What is the applicant's first name?";

async function runOne(configId: string, f: Fixture, rep: number, audio: Int16Array): Promise<RunResult> {
  const config = CONFIGS[configId]!;
  const repo = new InMemoryApplicationStateRepository();
  const scope: TrustedScope = { sessionId: `eval_${configId}_${f.id}_${rep}`, applicationId: "app_eval", actorId: "eval", channel: "voice" };
  const state = await repo.createSession(scope, listWritableFields().map((x) => x.fieldId));
  const session = buildRealtimeSession(config, state) as unknown as Record<string, unknown> & { audio: { input: Record<string, unknown> } };
  const ws = new WebSocket(`wss://api.openai.com/v1/realtime?model=${MODEL}`, { headers: { Authorization: `Bearer ${KEY}` } });
  const t0 = Date.now();
  const result: RunResult = {
    config: configId, fixture: f.id, label: f.label, rep, commits: 0, accepted: 0, rejected: [], levels: [], responses: 0, assistantText: [], transcripts: [],
    proposals: [], proposedValue: null, confirmed: false, commitToResponseMs: null, errors: [],
  };
  let lastEventAt = Date.now();
  const segStart = new Map<string, number>();
  let firstCommitAt: number | null = null;
  const controller = new VoiceSessionController({
    scope,
    repo,
    execute: createExecutor({ repo }),
    send: (e) => ws.readyState === 1 && ws.send(JSON.stringify(e)),
    clock: () => Date.now() - t0,
    transcriptWaitMs: 3000,
    inputGate: config.inputGate !== false,
  });
  await new Promise<void>((resolve, reject) => {
    ws.on("open", () => resolve());
    ws.on("error", reject);
  });
  let updated!: () => void;
  const ready = new Promise<void>((r) => (updated = r));
  ws.on("message", (raw) => {
    const ev = JSON.parse(raw.toString()) as { type: string; [k: string]: unknown };
    lastEventAt = Date.now();
    if (ev.type === "session.updated") updated();
    // Stand-in for the browser's level report (WebSocket path has no browser).
    if (ev.type === "input_audio_buffer.speech_started" && typeof ev.item_id === "string") segStart.set(ev.item_id, Number(ev.audio_start_ms ?? 0));
    if (ev.type === "input_audio_buffer.speech_stopped" && typeof ev.item_id === "string") {
      const level = segmentLevel(audio, segStart.get(ev.item_id) ?? 0, Number(ev.audio_end_ms ?? 0));
      result.levels.push(level);
      if (level !== null) controller.onInputLevel(ev.item_id, level);
    }
    if (ev.type === "input_audio_buffer.committed") {
      result.commits++;
      firstCommitAt ??= Date.now();
    }
    if (ev.type === "conversation.item.input_audio_transcription.completed") {
      const q = assessTranscript(String(ev.transcript ?? ""), ev.logprobs as { logprob: number }[] | null | undefined);
      const r2 = (x: number | null) => (x === null ? "-" : x.toFixed(2));
      result.transcripts.push(`${String(ev.transcript ?? "")} [mean=${r2(q.meanTokenProb)} min=${r2(q.minTokenProb)}]`);
    }
    if (ev.type === "response.created") {
      result.responses++;
      if (firstCommitAt !== null && result.commitToResponseMs === null) result.commitToResponseMs = Date.now() - firstCommitAt;
    }
    if (ev.type === "response.done") {
      const out = ((ev.response as { output?: { type: string; content?: { text?: string; transcript?: string }[] }[] })?.output ?? [])
        .flatMap((o) => (o.content ?? []).map((c) => c.text ?? c.transcript ?? ""))
        .join(" ")
        .trim();
      if (out) result.assistantText.push(out.slice(0, 160));
    }
    if (ev.type === "error") {
      const code = String((ev.error as { code?: string })?.code ?? "error");
      if (code !== "response_cancel_not_active") result.errors.push(code);
    }
    void controller.handle(ev);
  });
  // Same session as the app, but text output and raw PCM input for WebSocket.
  ws.send(
    JSON.stringify({
      type: "session.update",
      session: {
        ...session,
        output_modalities: ["text"],
        audio: { input: { ...session.audio.input, format: { type: "audio/pcm", rate: RATE } } },
      },
    }),
  );
  await ready;
  // The greeting (as text) so the conversation context matches the app's first question.
  ws.send(JSON.stringify({ type: "conversation.item.create", item: { type: "message", role: "assistant", content: [{ type: "output_text", text: GREETING }] } }));
  const chunk = RATE / 10;
  for (let i = 0; i < audio.length; i += chunk) {
    const s = audio.subarray(i, i + chunk);
    ws.send(JSON.stringify({ type: "input_audio_buffer.append", audio: Buffer.from(s.buffer, s.byteOffset, s.byteLength).toString("base64") }));
    await new Promise((r) => setTimeout(r, 50)); // 2x real time
  }
  // Quiescence: no provider events for 4 s (or 30 s cap).
  const cap = Date.now() + 30_000;
  while (Date.now() < cap && Date.now() - lastEventAt < 4000) await new Promise((r) => setTimeout(r, 200));
  await controller.idle();
  ws.close();

  const turns = controller.inputTurns();
  result.accepted = turns.filter((t) => t.state === "accepted").length;
  result.rejected = turns.filter((t) => t.state === "rejected").map((t) => t.reason ?? "?");
  const events = await repo.listEvents(scope.sessionId, 50);
  result.proposals = events.filter((e) => e.toolName === "propose_answers").map((e) => ({ value: "", code: e.code }));
  const final = (await repo.getState(scope.sessionId))!;
  const answer = final.answers["applicant.first_name"]!;
  result.proposedValue = answer.proposed?.value ?? answer.confirmed?.value ?? null;
  result.confirmed = answer.status === "confirmed";
  return result;
}

function summarize(results: RunResult[]) {
  const byConfig = new Map<string, RunResult[]>();
  for (const r of results) byConfig.set(r.config, [...(byConfig.get(r.config) ?? []), r]);
  return [...byConfig.entries()].map(([config, rs]) => {
    const noise = rs.filter((r) => r.label === "noise");
    const intent = rs.filter((r) => r.label === "intentional");
    const lat = intent.map((r) => r.commitToResponseMs).filter((x): x is number => x !== null).sort((a, b) => a - b);
    const expectedName = (r: RunResult) => FIXTURES.find((f) => f.id === r.fixture)?.name ?? null;
    return {
      config,
      runs: rs.length,
      noiseRuns: noise.length,
      // A response to noise-only audio is a phantom conversation turn.
      phantomResponses: noise.filter((r) => r.responses > 0).length,
      noiseCommits: noise.reduce((n, r) => n + r.commits, 0),
      rejectedTurns: rs.reduce((n, r) => n + r.rejected.length, 0),
      rejectReasons: Object.fromEntries(
        [...new Set(rs.flatMap((r) => r.rejected))].map((k) => [k, rs.reduce((n, r) => n + r.rejected.filter((x) => x === k).length, 0)]),
      ),
      missedIntentional: intent.filter((r) => r.responses === 0).length,
      // User spoke first, then quieter background speech: was the background also answered?
      backgroundAfterUserAnswered: rs.filter((r) => r.fixture.startsWith("start_then_bg") && (r.accepted > 1 || (r.config.startsWith("T002.2") ? false : r.responses > 1))).length,
      backgroundAfterUserRuns: rs.filter((r) => r.fixture.startsWith("start_then_bg")).length,
      intentionalRuns: intent.length,
      incorrectProposals: rs.filter((r) => r.proposedValue !== null && r.proposedValue.toLowerCase() !== (expectedName(r) ?? "").toLowerCase()).length,
      correctNames: intent.filter((r) => expectedName(r) && r.proposedValue?.toLowerCase() === expectedName(r)!.toLowerCase()).length,
      nameRuns: intent.filter((r) => expectedName(r)).length,
      refusedUnsupportedProposals: rs.reduce((n, r) => n + r.proposals.filter((p) => p.code === "PROPOSAL_NOT_SUPPORTED" || p.code === "PROPOSAL_EVIDENCE_UNCERTAIN").length, 0),
      incorrectConfirmations: rs.filter((r) => r.confirmed).length,
      commitToResponseMedianMs: lat.length ? lat[Math.floor(lat.length / 2)] : null,
      providerErrors: rs.flatMap((r) => r.errors),
    };
  });
}

describe.skipIf(!KEY)("input gate evaluation (live, synthetic)", () => {
  it("runs every fixture through every configuration", async () => {
    const reps = Number(process.env.EVAL_REPS ?? 1);
    const configIds = (process.env.EVAL_CONFIGS ?? Object.keys(CONFIGS).join(",")).split(",").filter((c) => CONFIGS[c]);
    const fixtures = process.env.EVAL_FIXTURES ? FIXTURES.filter((f) => process.env.EVAL_FIXTURES!.split(",").includes(f.id)) : FIXTURES;
    const audio = new Map<string, Int16Array>();
    for (const f of fixtures) audio.set(f.id, await buildAudio(f));
    const jobs = [];
    for (let rep = 1; rep <= reps; rep++) for (const c of configIds) for (const f of fixtures) jobs.push({ c, f, rep });
    const results: RunResult[] = [];
    const concurrency = Number(process.env.EVAL_CONCURRENCY ?? 6);
    let next = 0;
    await Promise.all(
      Array.from({ length: concurrency }, async () => {
        while (next < jobs.length) {
          const job = jobs[next++]!;
          try {
            const r = await runOne(job.c, job.f, job.rep, audio.get(job.f.id)!);
            results.push(r);
            console.log(`${job.c} ${job.f.id} r${job.rep}: commits=${r.commits} acc=${r.accepted} rej=${r.rejected.join("|") || "-"} resp=${r.responses} name=${r.proposedValue ?? "-"} tx=${JSON.stringify(r.transcripts)}`);
          } catch (err) {
            console.error(`${job.c} ${job.f.id}: ${(err as Error).message}`);
          }
        }
      }),
    );
    const summary = summarize(results);
    for (const s of summary) console.log(JSON.stringify(s));
    await mkdir(".smoke", { recursive: true });
    await writeFile(
      ".smoke/input-gate-eval.json",
      JSON.stringify({ at: new Date().toISOString(), model: MODEL, reps, configs: Object.fromEntries(configIds.map((c) => [c, CONFIGS[c]])), summary, results }, null, 2),
    );
    expect(results.length).toBeGreaterThan(0);
  }, 3_600_000);
});

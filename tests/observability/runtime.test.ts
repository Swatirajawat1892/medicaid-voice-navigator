import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Mastra } from "@mastra/core/mastra";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ApplicationRepository, RepositoryError } from "@/core/application/repository";
import { startObservability, telemetry } from "@/observability";
import { loadObservabilityConfig, projectRoot } from "@/observability/config";
import { observeRepository } from "@/observability/database-instrumentation";
import { recordHarnessEvent } from "@/observability/harness-instrumentation";
import { openStore } from "@/observability/storage";
import { inStudioTool } from "@/observability/studio";
import { activeSignals } from "@/observability/tracing";
import { providerUsage } from "@/observability/usage";
import { FORM, observe, SESSION, settle } from "./helpers";

/** TASK-OBS-001. Configuration, storage and the edges of the module. SYNTHETIC data. */
let dir: string;
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), "obs-")); });
afterEach(() => { vi.restoreAllMocks(); rmSync(dir, { recursive: true, force: true }); });
const config = (o: Partial<ReturnType<typeof loadObservabilityConfig>> = {}) => ({ enabled: true, databasePath: path.join(dir, "sub", "t.duckdb"), retentionDays: 7, logLevel: "info" as const, ...o });
const INFO = { sessionId: SESSION, savedApplication: true, model: "gpt-realtime-2.1", transcriptionModel: "gpt-4o-transcribe" };

describe("configuration", () => {
  it("has safe defaults inside the folder Git ignores", () => {
    expect(loadObservabilityConfig({})).toEqual({ enabled: true, databasePath: path.join(projectRoot(), "data", "local", "observability", "telemetry.duckdb"), retentionDays: 7, logLevel: "info" });
    expect(projectRoot(path.join(process.cwd(), "src", "mastra"))).toBe(process.cwd());
  });
  it("refuses wrong settings by name, without their value", () => {
    for (const [k, v] of [["OBSERVABILITY", "cloud"], ["OBSERVABILITY_DB_PATH", "relative.duckdb"], ["OBSERVABILITY_RETENTION_DAYS", "365"], ["OBSERVABILITY_LOG_LEVEL", "all"]] as const) {
      expect(() => loadObservabilityConfig({ [k]: v })).toThrow(k);
      expect(() => loadObservabilityConfig({ [k]: v })).not.toThrow(v === "365" ? "365" : `"${v}"`);
    }
  });
});

describe("switched off or unavailable", () => {
  it("off: nothing is configured, nothing is opened, every hook does nothing", async () => {
    const started = await startObservability(config({ enabled: false }), FORM);
    expect(started.mastra).toEqual({});
    expect(telemetry.enabled).toBe(false);
    expect(activeSignals()).toBeNull();
    const v = telemetry.voiceSession(INFO);
    const backend = { planResponse: () => 1 };
    expect(v.backend(backend)).toBe(backend);
    v.event({ kind: "session_created" });
    recordHarnessEvent({ kind: "grounding" });
    await expect(inStudioTool(undefined, "propose_answer", async () => ({ ok: true }))).resolves.toEqual({ ok: true });
  });
  it("a database that cannot be opened turns it off with one clear message", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const file = path.join(dir, "not-a-database.duckdb");
    writeFileSync(file, "this is not a database".repeat(500));
    const started = await startObservability(config({ databasePath: file }), FORM);
    expect(started.mastra).toEqual({});
    expect(telemetry.enabled).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toMatch(/Observability is off for this run/);
  }, 15_000);
});

describe("storage", () => {
  const listed = async (databasePath: string) => {
    const s = await openStore(databasePath, 7);
    const domain = (await s.storage.getStore("observability"))!;
    const traces = (await domain.listTraces({ pagination: { page: 0, perPage: 50 } })).spans;
    const logs = (await domain.listLogs({ pagination: { page: 0, perPage: 50 } })).logs;
    const names = (await domain.getMetricNames({})).names;
    const root = traces[0] ? await domain.getTrace({ traceId: traces[0].traceId }) : null;
    return { s, traces, logs, names, root };
  };
  it("keeps traces, metrics and logs over a restart, in a file only the owner can read", async () => {
    const started = await startObservability(config(), FORM);
    const mastra = new Mastra({ ...started.mastra });
    expect(telemetry.enabled).toBe(true);
    const v = telemetry.voiceSession(INFO);
    for (const e of [{ kind: "session_created" }, { kind: "user_speech_started" }, { kind: "user_turn_committed", turnId: "turn_1", itemId: "i" }, { kind: "user_transcript", turnId: "turn_1" }, { kind: "turn_decided", turnId: "turn_1", status: "rejected", reason: "empty" }, { kind: "session_ended", reason: "client_end" }]) v.event(e);
    await settle();
    await started.stop();
    await mastra.shutdown().catch(() => undefined);
    expect(telemetry.enabled).toBe(false);

    const { s, traces, logs, names, root } = await listed(config().databasePath);
    expect(traces.map((t) => t.name).sort()).toEqual(["voice.session", "voice.turn"]);
    expect(traces.every((t) => t.endedAt && (t.metadata as { sessionId: string }).sessionId === SESSION)).toBe(true);
    expect(root!.spans.length).toBeGreaterThan(0);
    expect(logs.map((l) => l.message)).toEqual(expect.arrayContaining(["session.started", "input.rejected", "session.ended"]));
    expect(names).toEqual(expect.arrayContaining(["voice_input", "voice_session_ms", "mastra_agent_duration_ms"]));
    await s.close();
    if (process.platform !== "win32") expect(statSync(config().databasePath).mode & 0o077).toBe(0);
  }, 30_000);
  it("refuses comments and scores, which are free text and do not pass the privacy gate", async () => {
    const s = await openStore(config().databasePath, 1);
    const domain = (await s.storage.getStore("observability"))!;
    const feedback = { feedbackId: "f", timestamp: new Date(), traceId: "a".repeat(32), feedbackType: "comment", feedbackSource: "user", value: "invented text" };
    await expect(domain.createFeedback({ feedback } as never)).rejects.toThrow(/not stored/);
    await expect(domain.batchCreateFeedback({ feedbacks: [feedback] } as never)).rejects.toThrow(/not stored/);
    await expect(domain.createScore({ score: { scoreId: "s", reason: "invented text" } } as never)).rejects.toThrow(/not stored/);
    expect((await domain.listFeedback({ pagination: { page: 0, perPage: 10 } })).feedback).toEqual([]);
    await s.close();
  }, 30_000);
  it("removes what is older than the retention period", async () => {
    const s = await openStore(config().databasePath, 1);
    const domain = (await s.storage.getStore("observability"))!;
    const log = (id: string, days: number) => ({ logId: id, timestamp: new Date(Date.now() - days * 86_400_000), level: "info" as const, message: "session.started", data: {} });
    await domain.batchCreateLogs({ logs: [log("old", 3), log("new", 0)] as never });
    await s.prune();
    expect((await domain.listLogs({ pagination: { page: 0, perPage: 10 } })).logs.map((l) => l.logId)).toEqual(["new"]);
    await s.close();
  }, 30_000);
});

describe("repository calls", () => {
  const command = { type: "confirm", address: { fieldId: "applicant.first_name", recordId: null }, candidateId: "cand_0001" } as const;
  const request = { commandId: "00000000-0000-4000-8000-00000000000a", expectedRevision: 3, command };
  const repo = (execute: () => Promise<unknown>) => ({ execute, load: async () => ({ view: {} }), revision: async () => 3, list: async () => [] }) as unknown as ApplicationRepository;
  const actor = { sessionId: "s" };

  it("pass results and errors through unchanged, and record type, result and revision", async () => {
    const o = observe();
    try {
      const applied = { ok: true, view: { revision: 4 }, replayed: false };
      expect(await observeRepository(repo(async () => applied)).execute(actor, "app", request)).toBe(applied);
      const stale = { ok: false, code: "STALE_REVISION", view: { revision: 9 } };
      expect(await observeRepository(repo(async () => stale)).execute(actor, "app", request)).toBe(stale);
      const lost = new RepositoryError("DATABASE_UNAVAILABLE", { cause: new Error("password=invented") });
      await expect(observeRepository(repo(async () => { throw lost; })).execute(actor, "app", request)).rejects.toBe(lost);
      expect(await observeRepository(repo(async () => applied)).revision(actor, "app")).toBe(3);
      await settle();
      const c = o.collector;
      expect(c.metrics.filter((m) => m.name === "app_command").map((m) => m.labels)).toEqual([{ command: "confirm", status: "applied" }, { command: "confirm", status: "refused", code: "STALE_REVISION" }, { command: undefined, status: "failed", code: "DATABASE_UNAVAILABLE" }].map((l) => JSON.parse(JSON.stringify(l))));
      expect(c.values("form_question", { status: "confirmed" })).toEqual([1]);
      expect(c.logs.map((l) => [l.level, l.message])).toEqual([["info", "command.applied"], ["warn", "revision.stale"], ["error", "command.failed"]]);
      expect(c.everything).not.toContain("invented");
    } finally {
      o.stop();
    }
  });
  it("work the same when recording fails", async () => {
    const o = observe();
    vi.spyOn(o.signals, "metric").mockImplementation(() => { throw new Error("bug"); });
    vi.spyOn(o.signals, "log").mockImplementation(() => { throw new Error("bug"); });
    const applied = { ok: true, view: { revision: 4 }, replayed: false };
    expect(await observeRepository(repo(async () => applied)).execute(actor, "app", request)).toBe(applied);
    await settle();
    o.stop();
  });
});

it("takes only numbers out of a provider event", () => {
  const usage = { input_tokens: 5, output_tokens: 2, note: "Maria" };
  expect(JSON.stringify(providerUsage({ type: "response.done", response: { id: "resp_1", output: [{ content: "Maria" }], usage } }))).not.toContain("Maria");
  expect(providerUsage({ type: "response.done", response: { id: "resp_1" } })).toBeNull();
  expect(providerUsage({ type: "response.done", response: null })).toBeNull();
  expect(providerUsage({ type: "conversation.item.input_audio_transcription.completed", item_id: "i", transcript: "Maria", usage: { type: "duration", seconds: 3 } })).toBeNull();
});

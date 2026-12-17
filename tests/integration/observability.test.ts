import { EventEmitter } from "node:events";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { createExecutor } from "@/core/harness/executor";
import { InMemoryApplicationStateRepository } from "@/core/state/in-memory-repository";
import type { RealtimeCallsApi, SidebandSocket } from "@/integrations/realtime/openai-calls";
import { VoiceSessionManager } from "@/integrations/realtime/voice-session-manager";
import { telemetry } from "@/observability";
import { observeRepository } from "@/observability/database-instrumentation";
import { createVoiceAccess } from "@/server/applications/voice-access";
import { createApplicationAccess } from "@/server/applications/voice-runtime";
import { observe, settle } from "../observability/helpers";
import { openApplication, repositoryOn, testPool } from "./helpers";
import { testContext } from "../voice/talk";

/** TASK-OBS-001. Real session manager, conversation, repository and PostgreSQL; only the provider is simulated. SYNTHETIC data. */
const pool = testPool();
afterAll(() => pool.end());
const voice = createVoiceAccess(pool);
let o: ReturnType<typeof observe>;
afterEach(() => o.stop());

class Socket extends EventEmitter implements SidebandSocket {
  readyState = 1;
  send() { /* not looked at here */ }
  close() { this.readyState = 3; }
}
function server(failCall = false) {
  const repo = new InMemoryApplicationStateRepository();
  const sockets: Socket[] = [];
  const api: RealtimeCallsApi = {
    createCall: async () => { if (failCall) throw new Error("no"); return { answerSdp: "v=0", callId: "call_1" }; },
    hangup: async () => undefined,
    openSideband: () => { const s = new Socket(); sockets.push(s); return s; },
  };
  const manager = new VoiceSessionManager({
    repo, execute: createExecutor({ repo }), api, telemetry,
    config: { model: "gpt-realtime-2.1", voice: "marin", transcriptionModel: "gpt-4o-transcribe", turnDetection: "server_vad", transcriptWaitMs: 500 },
    applications: createApplicationAccess(() => ({ repository: observeRepository(repositoryOn(pool)), voice }), { context: testContext }),
  });
  return { manager, sockets };
}
async function call(s: ReturnType<typeof server>, a: Awaited<ReturnType<typeof openApplication>>) {
  const { grant } = await voice.issueGrant(a.actor, a.id);
  const created = await s.manager.createForApplication({ grant });
  const session = s.manager.authorize(created.sessionId, created.sessionToken);
  return { id: created.sessionId, token: created.sessionToken, grant, session, connect: () => s.manager.startCall(session, "v=0\r\noffer") };
}
const speak = async (socket: Socket, session: { controller: { idle(): Promise<void> } }) => {
  const event = async (e: Record<string, unknown>) => { socket.emit("message", Buffer.from(JSON.stringify(e))); await session.controller.idle(); };
  socket.emit("open");
  await session.controller.idle();
  const reply = async (id: string, text: string | null, tool?: unknown) => {
    await event({ type: "response.created", response: { id } });
    if (text) await event({ type: "output_audio_buffer.started", response_id: id });
    await event({ type: "response.done", response: { id, status: "completed", output: [...(text ? [{ type: "message", content: [{ type: "output_audio", transcript: text }] }] : []), ...(tool ? [{ type: "function_call", name: "propose_answer", call_id: "call_1", status: "completed", arguments: JSON.stringify(tool) }] : [])] } });
    if (text) await event({ type: "output_audio_buffer.stopped", response_id: id });
  };
  await reply("resp_1", "Are you the contact person for this application, an authorized representative, or someone helping to fill it out?");
  await event({ type: "input_audio_buffer.speech_started", audio_start_ms: 0 });
  await event({ type: "input_audio_buffer.speech_stopped", audio_end_ms: 900 });
  await event({ type: "input_audio_buffer.committed", item_id: "item_1" });
  await event({ type: "conversation.item.input_audio_transcription.completed", item_id: "item_1", transcript: "I'm helping someone.", logprobs: [{ token: "I'm helping someone.", logprob: -0.01 }] });
  await reply("resp_2", null, { value: "helper" });
};

describe("a voice session on PostgreSQL", () => {
  it("shows the command and its transaction below the tool call that caused them", async () => {
    o = observe();
    const s = server();
    const a = await openApplication(pool);
    const c = await call(s, a);
    await c.connect();
    await speak(s.sockets[0]!, c.session as never);
    await s.manager.end(c.session, "client_end");
    await settle();

    const t = o.collector;
    expect(t.below(t.turn("turn_1"))).toEqual(expect.arrayContaining(["tool.execute > application.command", "tool.execute > application.command > postgres.transaction"]));
    const command = t.named("application.command")[0]!;
    expect(command.metadata).toMatchObject({ command: "propose", status: "applied", expectedRevision: 0, applicationRevision: 1, candidateId: "cand_0001", fieldId: "parties.respondent_role", sessionId: c.id, turnId: "turn_1", toolCallId: "call_1", responseId: "resp_2" });
    expect(command.metadata.commandId).toMatch(/^[0-9a-f-]{36}$/);
    const transaction = t.ended.find((x) => x.parentSpanId === command.id)!;
    expect(transaction.metadata.status).toBe("committed");
    expect(transaction.endTime!.getTime()).toBeGreaterThanOrEqual(transaction.startTime.getTime());
    expect(t.values("app_command", { command: "propose", status: "applied" })).toEqual([1]);
    expect(t.values("db_transaction_ms", { status: "committed" }).length).toBeGreaterThan(1);
    // Once for the form version and once for the conversation.
    expect(t.values("app_operation_ms", { operation: "load", status: "ok" })).toHaveLength(2);
    expect(o.signals.problems).toEqual({ metadata: 0, errors: 0 });
    // Neither credentials nor the application's ID are in it.
    for (const secret of [c.token, c.grant, a.id, a.actor.sessionId, "helping"]) expect(t.everything).not.toContain(secret);
  });

  it("ends the traces of a session that is replaced, and keeps the new one apart", async () => {
    o = observe();
    const s = server();
    const a = await openApplication(pool);
    const first = await call(s, a);
    await first.connect();
    const second = await call(s, a);
    await settle();
    const [ended] = o.collector.named("voice.session");
    expect(ended!.metadata).toMatchObject({ sessionId: first.id, reason: "replaced" });
    expect(o.collector.named("voice.session")).toHaveLength(1);
    await s.manager.shutdown();
    await settle();
    expect(o.collector.named("voice.session").map((x) => [x.metadata.sessionId, x.metadata.reason])).toEqual([[first.id, "replaced"], [second.id, "server_shutdown"]]);
  });

  it("shows a call the provider refused as an error", async () => {
    o = observe();
    const c = await call(server(true), await openApplication(pool));
    await expect(c.connect()).rejects.toMatchObject({ code: "UPSTREAM_CALL_FAILED" });
    await settle();
    expect(o.collector.named("voice.session")[0]).toMatchObject({ outcome: "error", errorInfo: { message: "UPSTREAM_CALL_FAILED" } });
    expect(o.collector.logs.find((l) => l.message === "session.failed")).toMatchObject({ level: "error" });
  });
});

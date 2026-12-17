import type { ExportedLog, ExportedMetric, LogEvent, MetricEvent, ObservabilityExporter, TracingEvent } from "@mastra/core/observability";
import { activate, createObservability } from "@/observability";
import { VoiceRecorder } from "@/observability/voice-instrumentation";
import { ApplicationConversation } from "@/core/voice/conversation";
import { ApplicationBackend } from "@/integrations/realtime/application-backend";
import { VoiceSessionController } from "@/integrations/realtime/voice-session-controller";
import { commandIdFor } from "@/server/applications/voice-port";
import { ohioMedicaidRegistry as reg } from "@forms/ohio-medicaid/2025-11";
import { confirmationPlan } from "@forms/ohio-medicaid/2025-11/confirmation";
import { spokenChoices } from "@forms/ohio-medicaid/2025-11/voice";
import { memoryApplication, testContext } from "../voice/talk";

/** What an exporter or database would receive. */
export interface Span {
  id: string; traceId: string; parentSpanId?: string; name: string; type: string; isEvent: boolean; startTime: Date; endTime?: Date; outcome?: string | null; stopReason?: string; tags?: string[];
  metadata: Record<string, unknown>; attributes: Record<string, unknown>; input?: unknown; output?: unknown; errorInfo?: { message: string; stack?: string }; links?: { traceId: string; spanId: string }[]; entityId?: string;
}
export class Collector implements ObservabilityExporter {
  readonly name = "collector";
  readonly events: TracingEvent[] = [];
  readonly logs: ExportedLog[] = [];
  readonly metrics: ExportedMetric[] = [];
  async exportTracingEvent(e: TracingEvent) { this.events.push(e); }
  async onLogEvent(e: LogEvent) { this.logs.push(e.log); }
  async onMetricEvent(e: MetricEvent) { this.metrics.push(e.metric); }
  async flush() { /* nothing is buffered */ }
  async shutdown() { /* nothing is open */ }

  get ended(): Span[] { return this.events.filter((e) => e.type === "span_ended" || e.exportedSpan.isEvent).map((e) => e.exportedSpan as unknown as Span); }
  get started(): Span[] { return this.events.filter((e) => e.type === "span_started" && !e.exportedSpan.isEvent).map((e) => e.exportedSpan as unknown as Span); }
  named(name: string) { return this.ended.filter((s) => s.name === name); }
  turn(id: string) { return this.named("voice.turn").find((s) => s.metadata.turnId === id)!; }
  /** Names of everything below a span, as "parent > child". */
  below(s: Span): string[] { return this.ended.filter((c) => c.parentSpanId === s.id).flatMap((c) => [c.name, ...this.below(c).map((n) => `${c.name} > ${n}`)]); }
  values(name: string, labels: Record<string, string> = {}) { return this.metrics.filter((m) => m.name === name && Object.entries(labels).every(([k, v]) => m.labels[k] === v)).map((m) => m.value); }
  get everything() { return JSON.stringify([this.events, this.logs, this.metrics]); }
  /** The same without random IDs, for secrets that are only digits: "4711" sometimes occurs inside a random ID. Only whole IDs in quotes are left out. */
  get everythingButIds() { return this.everything.replace(/"(?:[0-9a-f]{16}|[0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})"/g, '"id"'); }
}

export const FORM = { fields: new Map(reg.form.fields.map((f) => [f.id, f.section as string])), sections: new Set(reg.form.sections.map((s) => s.id)), groups: new Set(reg.form.groups.map((g) => g.id)) };
export function observe(exporter: ObservabilityExporter = new Collector()) {
  const o = createObservability(exporter);
  const stop = activate(o.signals, FORM);
  return { ...o, collector: exporter as Collector, stop };
}
export const SESSION = "vs_00000000-0000-4000-8000-000000000001";
export const settle = () => new Promise((r) => setTimeout(r, 0));

/** SYNTHETIC. The real controller, backend and conversation; only the provider's events are simulated. */
export async function voiceCall(signals: ReturnType<typeof observe>["signals"] | null, app = memoryApplication(), o: { grouped?: boolean; context?: "full" | "bounded" } = {}) {
  const recorder = signals ? new VoiceRecorder(signals, { sessionId: SESSION, savedApplication: true, model: "gpt-realtime-2.1", transcriptionModel: "gpt-4o-transcribe", interruptionMode: "controlled", confirmationMode: o.grouped ? "grouped" : "immediate", contextMode: o.context ?? testContext }) : null;
  const conversation = await ApplicationConversation.open({ registry: reg, port: app.port, phrases: spokenChoices, context: o.context ?? testContext, record: (e) => c.record(e), ...(o.grouped ? { plan: confirmationPlan } : {}), commandId: (a) => commandIdFor("binding", a) });
  const sent: Record<string, unknown>[] = [];
  const backend = new ApplicationBackend({ conversation, onAccessEnded: () => undefined, record: (code) => c.record({ kind: "application_error", code }) });
  const c: VoiceSessionController = new VoiceSessionController({ backend: recorder?.backend(backend) ?? backend, ...(recorder ? { telemetry: recorder } : {}), send: (e) => sent.push(e), clock: () => performance.now(), gate: "guarded", transcriptWaitMs: 60 });
  const ev = async (e: Record<string, unknown>) => { await c.handle(e as { type: string }); await c.idle(); };
  const now = () => (sent.filter((e) => e.type === "response.create").at(-1)!.response as { instructions: string }).instructions.split("\nNOW: ")[1]!;
  let n = 0;
  const self = {
    c, app, recorder, sent, ev, conversation, now, line: () => { const m = /"([^"]+)"/.exec(now()); if (!m) throw new Error(`no line in: ${now()}`); return m[1]!; },
    replies: async (text: string | null, o: { tool?: [string, unknown]; status?: string; reason?: string; heard?: "stopped" | "cleared" | "playing"; usage?: unknown } = {}) => {
      const id = `resp_${++n}`;
      await ev({ type: "response.created", response: { id } });
      if (text) await ev({ type: "output_audio_buffer.started", response_id: id });
      const output = [...(text ? [{ type: "message", content: [{ type: "output_audio", transcript: text }] }] : []), ...(o.tool ? [{ type: "function_call", name: o.tool[0], call_id: `call_${n}`, arguments: JSON.stringify(o.tool[1]), status: "completed" }] : [])];
      await ev({ type: "response.done", response: { id, status: o.status ?? "completed", ...(o.reason ? { status_details: { reason: o.reason } } : {}), output, ...(o.usage ? { usage: o.usage } : {}) } });
      if (text && o.heard !== "playing") await ev({ type: `output_audio_buffer.${o.heard ?? "stopped"}`, response_id: id });
      return id;
    },
    starts: () => ev({ type: "input_audio_buffer.speech_started", audio_start_ms: ++n * 1000 }),
    ends: async (text: string, p = 0.95) => {
      const item = `item_${++n}`;
      await ev({ type: "input_audio_buffer.speech_stopped", audio_end_ms: n * 1000 + 900 });
      await ev({ type: "input_audio_buffer.committed", item_id: item });
      await ev({ type: "conversation.item.input_audio_transcription.completed", item_id: item, transcript: text, logprobs: [{ token: text, logprob: Math.log(p) }] });
    },
    says: async (text: string, p?: number) => { await self.starts(); await self.ends(text, p); },
  };
  c.record({ kind: "session_created" });
  c.requestGreeting();
  await c.idle();
  return self;
}

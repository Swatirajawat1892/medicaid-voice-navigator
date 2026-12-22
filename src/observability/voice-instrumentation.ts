import { categoryOf, SessionLedger, type Traffic } from "../cost/ledger";
import { DEFAULT_PRICES, type Estimate, inputUnknown, LANES, type PriceCatalog } from "../cost/pricing";
import { EntityType, SpanType, type UsageStats } from "@mastra/core/observability";
import { HARNESS_EVENTS, harnessEvent, isRegisteredEvent, log } from "./harness-instrumentation";
import { LogLimiter } from "./logging";
import { VOICE_AGENT } from "./sanitization";
import { currentScope, type Data, inScope, intercept, type Operation, quietly, type Scope, type Signals, watch } from "./tracing";
import type { DiagnosticEvent, ProviderUsage, TokenUsage, VoiceSessionInfo, VoiceTelemetry } from "./types";
import { knownTool } from "./vocabulary";

/** A turn with nothing running is over after this time without another event. It ends at its last event, not at the end of the wait. */
const QUIET_MS = 1500;
/** Never more turns open at once; the oldest is ended. Normal calls have one or two. */
const MAX_OPEN_TURNS = 8;
const MAX_REMEMBERED = 200;

interface Turn {
  op: Operation;
  trigger: string;
  seq: number | null;
  last: Date;
  open: Set<Operation>;
  /** Tool calls the model asked for that have not finished. */
  toolsPending: number;
  decision: string | null;
  /** Accepted, but no reply was requested yet. It stays open even if something else is heard meanwhile. */
  unanswered: boolean;
  answered: boolean;
  interruptedAssistant: boolean;
  heardModel: boolean;
  closed: boolean;
  timer: NodeJS.Timeout | null;
}
interface Response {
  turn: Turn;
  op: Operation;
  trigger: string;
  requestedAt: number;
  playback: { op: Operation; since: number } | null;
  hasAudio: boolean;
  /** The question or read-back this reply was made for, and which one. */
  step: { kind: string; key: string; /** Length of its instructions. */ characters?: number | undefined } | null;
  omitted: boolean;
  /** Started by the provider and not reported as done. */
  unfinished: boolean;
  /** Bounded context: what this reply got to see. */
  selection: Data;
}

const TALK: Readonly<Record<string, string>> = { talk_pressed: "pressed", talk_released: "released", hold_to_talk_on: "on", hold_to_talk_off: "off" };
/** Whole micro-dollars: metadata keeps three decimals, too few for one reply. Undefined: no amount is known. */
const micro = (usd: number | null): number | undefined => (usd === null ? undefined : Math.round(usd * 1e6));
/** Only where the amount rests on an assumption. */
const rangeOf = (c: { status: string; range: readonly [number, number] | null }) => (c.status === "uncertain" && c.range ? { costLowMicroUsd: micro(c.range[0]), costHighMicroUsd: micro(c.range[1]) } : {});
const usageStats = (u: TokenUsage): UsageStats => ({
  inputTokens: u.inputTokens, outputTokens: u.outputTokens,
  // Mastra counts cached tokens separately from the rest.
  inputDetails: { text: Math.max(0, u.inputText - (u.cached - u.cachedAudio)), audio: Math.max(0, u.inputAudio - u.cachedAudio), cacheRead: u.cached },
  outputDetails: { text: u.outputText, audio: u.outputAudio },
});
function remember<K, V>(map: Map<K, V>, key: K, value: V) {
  map.set(key, value);
  if (map.size > MAX_REMEMBERED) map.delete(map.keys().next().value as K);
}

/**
 * Turns the events of one voice session into traces: one for the session and
 * one for every turn, linked by the session ID. Separate turns stay readable
 * in Studio during a long call, and a finished turn can be looked at at once.
 *
 * Provider events arrive one by one over a socket, outside of any request.
 * They are matched by turn and response ID. Work inside the server (planning a
 * reply, a tool call, a transaction) runs in a scope that names its parent.
 */
export class VoiceRecorder implements VoiceTelemetry {
  private readonly session: Operation;
  private readonly sessionScope: Scope;
  private readonly startedAt = Date.now();
  private readonly turns = new Set<Turn>();
  private readonly bySeq = new Map<number, Turn>();
  private readonly responses = new Map<string, Response>();
  private readonly usages = new Map<string, TokenUsage>();
  private readonly tools = new Map<string, true>();
  private readonly transcriptions = new Map<number, { op: Operation; at: number }>();
  private readonly itemTurns = new Map<string, number>();
  private latest: Turn | null = null;
  private speech: { turn: Turn; op: Operation } | null = null;
  private requested: Response | null = null;
  private lastDone: Response | null = null;
  private lastPlayed: Response | null = null;
  private planned: Response["step"] = null;
  private lastAsked: string | null = null;
  private stopCause: string | null = null;
  private finished = false;
  private readonly counts = { turns: 0, responses: 0, toolCalls: 0 };
  /** From the end of the user's speech to the first sound of the reply, once per turn. For the session's p50 and p90. */
  private readonly latencies: number[] = [];
  private providerErrors = 0;
  private readonly ledger: SessionLedger;
  private traffic: Traffic = "unlabelled";
  private confirmations = 0;
  private recoveries = 0;
  private readonly whole = new Map<string, number>();
  private reachedEnd = false;

  constructor(private readonly signals: Signals, private readonly info: VoiceSessionInfo, prices: PriceCatalog = DEFAULT_PRICES) {
    this.ledger = new SessionLedger(prices, { assistant: info.model, transcription: info.transcriptionModel });
    this.session = signals.root("voice.session", { sessionId: info.sessionId, savedApplication: info.savedApplication, synthetic: true, channel: "voice", model: info.model, reasoningEffort: info.reasoningEffort, transcriptionModel: info.transcriptionModel, interruptionMode: info.interruptionMode, confirmationMode: info.confirmationMode, contextMode: info.contextMode, applicationRef: info.applicationRef });
    this.sessionScope = { signals, at: this.session, channel: "voice", limiter: new LogLimiter(), memory: { planned: null } };
  }

  event(e: DiagnosticEvent): void {
    quietly(this.signals, () => this.on(e));
  }
  usage(u: ProviderUsage): void {
    quietly(this.signals, () => {
      if (u.for === "response") return remember(this.usages, u.responseId, u.usage);
      const turn = this.bySeq.get(this.itemTurns.get(u.itemId) ?? -1);
      if (!this.transcribed(u.itemId, u.usage, turn)) return; // The same transcript again.
      for (const [kind, n] of [["input_text", u.usage.inputText], ["input_audio", u.usage.inputAudio], ["output_text", u.usage.outputTokens]] as const) if (n > 0) this.signals.metric("transcription_tokens", n, { kind }, turn?.op ?? this.session);
    });
  }
  clientMetric(m: { kind: string; valueMs: number; responseId?: string | undefined }): void {
    quietly(this.signals, () => {
      const at = (m.responseId ? this.responses.get(m.responseId)?.turn.op : undefined) ?? this.latest?.op ?? this.session;
      if (m.kind === "first_audible_after_speech_stopped") this.signals.metric("voice_first_audible_ms", m.valueMs, {}, at);
      else if (m.kind === "interruption_to_silence") this.signals.metric("voice_interruption_to_silence_ms", m.valueMs, {}, at);
      else if (m.kind === "speech_to_silence") this.signals.metric("voice_speech_to_silence_ms", m.valueMs, {}, at);
      else if (["possible_speech", "sound_held", "sustained_speech", "closing_words"].includes(m.kind)) this.soundFilter(m.kind, m.valueMs);
      else if (TALK[m.kind]) this.talkButton(TALK[m.kind]!, m.valueMs);
    });
  }

  /** Decisions of the page's microphone filter. They arrive a moment later and belong to what is going on then. */
  private soundFilter(decision: string, ms: number): void {
    const scope = this.scopeOf(this.latest?.closed === false ? this.latest : null);
    const event = decision === "possible_speech" ? "speech_filter.possible" : decision === "sound_held" ? "speech_filter.held" : "speech_filter.passed";
    const data = { event, decision, ...(decision === "possible_speech" ? {} : { durationMs: ms }) };
    scope.at?.moment("audio.speech_filter", data);
    this.signals.metric("voice_sound_filter", 1, { decision }, scope.at);
    if (decision !== "possible_speech") {
      this.signals.metric("voice_sound_filter_ms", ms, { decision }, scope.at);
      log(scope, "info", event, data);
    }
  }
  private talkButton(status: string, ms: number): void {
    const scope = this.scopeOf(this.latest?.closed === false ? this.latest : null);
    const event = status === "pressed" ? "talk_button.pressed" : status === "released" ? "talk_button.released" : "talk_button.mode";
    const data = { event, status, ...(status === "released" ? { durationMs: ms } : {}) };
    scope.at?.moment("harness.event", data);
    this.signals.metric("voice_talk_button", 1, { status }, scope.at);
    if (status === "released") this.signals.metric("voice_talk_button_ms", ms, {}, scope.at);
    log(scope, "info", event, data);
  }

  /** Times planning and tool calls at the interface between the voice controller and what the conversation is about. */
  backend<T extends object>(backend: T): T {
    type Any = { planResponse(kind: string, turns: { userTurnSeq: number }[], ...more: unknown[]): unknown; execute(call: { name: string; callId: string; responseId: string }): unknown; onApplicationChanged?(): unknown };
    const inner = backend as unknown as Any;
    return intercept(backend, {
      planResponse: ((kind: string, turns: { userTurnSeq: number }[], ...more: unknown[]) => {
        let op: Operation | null = null;
        let turn: Turn | null = null;
        quietly(this.signals, () => {
          turn = kind === "greeting" ? this.turnFor("greeting") : ((kind === "turn" ? this.bySeqOpen(turns.at(-1)?.userTurnSeq) : null) ?? this.current(kind));
          this.answering(turn);
          op = this.open(turn, turn.op.child("harness.plan_reply", { trigger: kind }));
          this.planned = null;
        });
        const result = this.within(op, () => inner.planResponse(kind, turns, ...more), kind);
        watch(result, () => this.close(turn, op), (e) => this.close(turn, op, (e as { name?: string })?.name === "AccessEndedError" ? "ACCESS_ENDED" : "INTERNAL_ERROR"));
        return result;
      }) as never,
      // The page saved something. It can come at any time and starts no turn of its own.
      onApplicationChanged: (() => {
        let op: Operation | null = null;
        const turn = this.latest?.closed === false ? this.latest : null;
        quietly(this.signals, () => {
          op = (turn?.op ?? this.session).child("harness.notice_change");
          if (turn) this.open(turn, op);
        });
        const result = this.within(op, () => inner.onApplicationChanged!());
        watch(result, (r) => this.close(turn, op, null, { status: r as string }), () => this.close(turn, op, "INTERNAL_ERROR"));
        return result;
      }) as never,
      execute: ((call: { name: string; callId: string; responseId: string }) => {
        let op: Operation | null = null;
        let turn: Turn | null = null;
        quietly(this.signals, () => {
          turn = this.turnOf(call.responseId) ?? this.current("follow_up");
          op = this.open(turn, this.toolSpan(turn, call.name, call.callId, call.responseId));
          remember(this.tools, call.callId, true);
        });
        const result = this.within(op, () => inner.execute(call));
        watch(result, (r) => {
          const entry = (r as { entry?: { status?: string; code?: string; version?: number } } | undefined)?.entry;
          const ok = entry?.status !== "rejected";
          this.close(turn, op, null, { status: ok ? (entry?.status ?? "executed") : "refused", code: entry?.code, applicationRevision: entry?.version }, { success: ok });
        }, () => this.close(turn, op, "INTERNAL_ERROR"));
        return result;
      }) as never,
    });
  }

  // -------------------------------------------------------------------------
  // Turns

  private startTurn(trigger: string): Turn {
    for (const t of this.turns) if (this.idle(t)) this.endTurn(t);
    while (this.turns.size >= MAX_OPEN_TURNS) this.endTurn(this.turns.values().next().value as Turn, "abandoned");
    const op = this.signals.root("voice.turn", { sessionId: this.info.sessionId, synthetic: true, channel: "voice", trigger }, {
      type: SpanType.AGENT_RUN, entity: { type: EntityType.AGENT, ...VOICE_AGENT }, attributes: { model: this.info.model, provider: "openai" },
      links: [{ traceId: this.session.span.traceId, spanId: this.session.span.id }],
    });
    const turn: Turn = { op, trigger, seq: null, last: new Date(), open: new Set(), toolsPending: 0, decision: null, unanswered: false, answered: false, interruptedAssistant: false, heardModel: false, closed: false, timer: null };
    this.turns.add(turn);
    this.latest = turn;
    this.counts.turns++;
    return turn;
  }
  /** The newest turn of this kind if it is still open, or a new one. */
  private turnFor(trigger: string): Turn {
    return this.latest && !this.latest.closed && this.latest.trigger === trigger ? this.latest : this.startTurn(trigger);
  }
  private current(trigger: string): Turn {
    return this.latest && !this.latest.closed ? this.latest : this.startTurn(trigger);
  }
  private bySeqOpen(seq: number | undefined): Turn | null {
    const t = seq === undefined ? undefined : this.bySeq.get(seq);
    return t && !t.closed ? t : null;
  }
  private turnOf(responseId: unknown): Turn | null {
    const t = typeof responseId === "string" ? this.responses.get(responseId)?.turn : undefined;
    return t && !t.closed ? t : null;
  }
  private readonly idle = (t: Turn) => t.open.size === 0 && t.toolsPending <= 0 && !t.unanswered && this.speech?.turn !== t;

  private touch(t: Turn): void {
    if (t.closed) return;
    t.last = new Date();
    if (t.timer) clearTimeout(t.timer);
    t.timer = setTimeout(() => quietly(this.signals, () => { if (this.idle(t)) this.endTurn(t); }), QUIET_MS);
    t.timer.unref?.();
  }
  private endTurn(t: Turn, reason?: string, status?: string): void {
    if (t.closed) return;
    t.closed = true;
    if (t.timer) clearTimeout(t.timer);
    for (const op of t.open) op.end({ outcome: "aborted", reason: reason ?? "superseded" });
    t.open.clear();
    this.turns.delete(t);
    t.op.end({ outcome: reason ? "aborted" : "success", ...(reason ? { reason } : {}), at: reason ? new Date() : t.last, data: { ...(t.seq === null ? {} : { turnId: `turn_${t.seq}` }), ...(t.decision ? { decision: t.decision } : {}), status } });
  }

  /** One reply answers everything said so far: earlier turns without a reply of their own are over. */
  private answering(turn: Turn): void {
    turn.unanswered = false;
    turn.answered = true;
    for (const t of [...this.turns]) {
      if (t === turn || !t.unanswered || (turn.seq !== null && t.seq !== null && t.seq > turn.seq)) continue;
      t.unanswered = false;
      if (this.idle(t)) this.endTurn(t, undefined, "superseded");
    }
  }

  private open(t: Turn, op: Operation): Operation {
    t.open.add(op);
    this.touch(t);
    return op;
  }
  private close(t: Turn | null, op: Operation | null, failed: string | null = null, data: Data = {}, attributes?: Record<string, unknown>): void {
    quietly(this.signals, () => {
      if (!op) return;
      op.end({ data, ...(attributes ? { attributes } : {}), ...(failed ? { outcome: "error", reason: failed } : {}) });
      if (t) {
        t.open.delete(op);
        this.touch(t);
      }
    });
  }
  private within<T>(op: Operation | null, work: () => T, contextReason?: string): T {
    return op ? inScope({ ...this.sessionScope, at: op, ...(contextReason ? { contextReason } : {}) }, work) : work();
  }
  private scopeOf(t: Turn | null): Scope {
    return { ...this.sessionScope, at: t?.op ?? this.session };
  }
  private toolSpan(t: Turn, name: unknown, callId: unknown, responseId: unknown, startTime?: Date): Operation {
    const tool = knownTool(String(name ?? ""));
    return t.op.child("tool.execute", { tool, toolCallId: callId as string, responseId: responseId as string }, { type: SpanType.TOOL_CALL, entity: { type: EntityType.TOOL, id: tool, name: tool }, attributes: { toolCallId: callId, toolType: "function" }, ...(startTime ? { startTime } : {}) });
  }

  // -------------------------------------------------------------------------
  // Events

  private on(e: DiagnosticEvent): void {
    this.progress(e);
    if (HARNESS_EVENTS.has(e.kind) || isRegisteredEvent(e.kind)) {
      if (e.kind === "context_built") this.planned = typeof e.code === "string" ? { kind: e.code, key: `${e.code}/${String(e.recordId ?? "")}/${String(e.fieldId ?? "")}`, characters: Number(/\bchars:(\d+)/.exec(String(e.status ?? ""))?.[1] ?? NaN) || undefined } : null;
      if (e.status === "not_said" && this.lastDone) this.lastDone.omitted = true;
      // Inside an operation its scope is the parent; otherwise the turn being talked about. How a reply
      // was heard belongs to the turn of that reply, even if the user is already saying something new.
      const scope = currentScope();
      const about = ["read_back", "question"].includes(e.kind) ? (["delivered", "interrupted"].includes(String(e.status)) ? this.lastPlayed : ["not_said", "undelivered"].includes(String(e.status)) ? this.lastDone : null)?.turn : undefined;
      if (about && !about.closed) return harnessEvent(this.scopeOf(about), e);
      return harnessEvent(scope?.signals === this.signals && scope.at && !scope.at.ended ? scope : this.scopeOf(this.latest?.closed === false ? this.latest : null), e);
    }
    const seq = typeof e.turnId === "string" ? Number(/^turn_(\d+)$/.exec(e.turnId)?.[1] ?? NaN) : NaN;
    const str = (k: string) => (typeof e[k] === "string" ? (e[k] as string) : undefined);
    const responseId = str("responseId");
    const { signals } = this;
    const ids = { ...(Number.isNaN(seq) ? {} : { turnId: `turn_${seq}` }), ...(responseId ? { responseId } : {}) };
    if (this.finished) {
      if (e.kind === "call_hangup_failed" || (e.kind === "binding_ended" && e.status === "failed")) log(this.sessionScope, "warn", "session.connection", { status: "failed" });
      return;
    }

    switch (e.kind) {
      case "session_bound":
        return this.session.set({ applicationRevision: e.version as number });
      case "session_created":
        return log(this.sessionScope, "info", "session.started", { savedApplication: this.info.savedApplication });
      case "greeting_requested":
        this.touch(this.turnFor("greeting"));
        return;

      case "user_speech_started": {
        if (this.speech) this.dropSpeech("not_committed");
        const turn = this.startTurn("speech");
        this.speech = { turn, op: this.open(turn, turn.op.child("audio.speech_detection", e.status === "assistant_speaking" ? { overlapsAssistant: true } : {})) };
        return;
      }
      case "user_speech_stopped":
        if (this.speech) this.close(this.speech.turn, this.speech.op);
        return;
      case "user_turn_committed": {
        const turn = this.speech?.turn ?? this.startTurn("speech");
        if (this.speech) this.close(turn, this.speech.op, null, { speechMs: e.durationMs as number });
        this.speech = null;
        if (Number.isNaN(seq)) return this.touch(turn);
        turn.seq = seq;
        turn.op.set(ids);
        remember(this.bySeq, seq, turn);
        if (typeof e.itemId === "string") remember(this.itemTurns, e.itemId, seq);
        this.transcriptions.set(seq, { op: this.open(turn, turn.op.child("speech.transcription", { model: this.info.transcriptionModel })), at: Date.now() });
        return;
      }
      case "user_transcript_wait_timeout":
        log(this.scopeOf(this.bySeqOpen(seq)), "warn", "transcript.timeout", ids);
        return;
      case "user_transcript":
      case "user_transcript_failed": {
        const t = this.transcriptions.get(seq);
        const turn = this.bySeqOpen(seq);
        if (!t) return;
        this.transcriptions.delete(seq);
        const failed = e.kind === "user_transcript_failed";
        this.close(turn, t.op, failed ? "transcription_failed" : null, { status: failed ? "failed" : "completed", quality: str("code") });
        // The provider reports the tokens in the same event, so by now they are known or missing. A failed transcript may still be billed.
        const item = [...this.itemTurns].find(([, s]) => s === seq)?.[0];
        if (item) this.transcribed(item, null, turn);
        if (!failed) signals.metric("voice_transcription_ms", Date.now() - t.at, {}, turn?.op ?? this.session);
        return;
      }
      case "turn_decided":
      case "turn_assessed": {
        const turn = this.bySeqOpen(seq);
        const decision = str("status") ?? "pending", reason = str("reason");
        if (turn) {
          turn.decision = decision;
          turn.unanswered = decision !== "rejected" && !turn.answered;
          turn.op.moment("harness.input_gate", { ...ids, decision, reason });
          this.touch(turn);
        }
        signals.metric("voice_input", 1, { decision, reason }, turn?.op ?? this.session);
        if (decision === "rejected" && turn?.interruptedAssistant) signals.metric("voice_suspected_false_interruption", 1, { reason }, turn.op);
        return log(this.scopeOf(turn), decision === "accepted" ? "info" : "warn", decision === "accepted" ? "input.accepted" : decision === "clarify" ? "input.clarification" : "input.rejected", { ...ids, decision, reason });
      }
      case "text_replace_failed": {
        const turn = this.bySeqOpen(seq);
        return log(this.scopeOf(turn), "warn", "input.clarification", { ...ids, reason: `text_replace_failed:${str("reason") ?? ""}` });
      }

      case "response_requested": {
        if (this.requested) this.endResponse(this.requested, "aborted", "abandoned");
        const trigger = (str("reason") ?? "continuation").split(":")[0]!;
        const turn = this.bySeqOpen(Number.isNaN(seq) ? undefined : seq) ?? this.turnOf(responseId) ?? (trigger === "greeting" ? this.turnFor("greeting") : this.current(trigger));
        this.answering(turn);
        this.requested = this.startResponse(turn, trigger);
        return;
      }
      case "response_created": {
        // Without our own request, the provider answered by itself (VOICE_INPUT_GATE=off).
        const r = this.requested ?? this.startResponse(this.bySeqOpen(Number.isNaN(seq) ? undefined : seq) ?? this.current("turn"), "turn");
        this.requested = null;
        this.answering(r.turn);
        r.op.set({ responseId, applicationRevision: e.version as number });
        if (responseId) remember(this.responses, responseId, r);
        r.unfinished = true;
        this.touch(r.turn);
        return;
      }
      case "provider_session": {
        const parts = [str("status"), str("code")], configAgreement = parts.includes("different") ? "different" : parts.includes("not_reported") ? "not_reported" : "as_requested";
        this.session.set({ effectiveModel: e.model === "not_reported" ? undefined : str("model"), effectiveEffort: str("effort"), configAgreement });
        if (configAgreement === "different") log(this.sessionScope, "error", "session.different", { configAgreement });
        return;
      }
      case "context_selected": {
        const r = this.requested, reason = str("reason"), count = typeof e.count === "number" ? e.count : undefined;
        if (r) r.selection = { selection: str("status"), wholeReason: reason, selectedItems: count, selectedKinds: str("items") };
        if (reason) this.whole.set(reason, (this.whole.get(reason) ?? 0) + 1);
        signals.metric("context_selection", 1, { status: str("status"), reason }, r?.op ?? this.session);
        if (count !== undefined) signals.metric("context_items", count, {}, r?.op ?? this.session);
        return;
      }
      case "response_request_dropped":
        return log(this.scopeOf(this.latest), "error", "response.dropped", { trigger: str("code") });
      case "response_withheld":
        this.planned = null;
        return log(this.scopeOf(this.latest), "info", "response.withheld", { code: str("code") });
      case "response_held":
        return log(this.scopeOf(this.latest), "info", "response.held", { code: `${(str("reason") ?? "").toUpperCase()}_INCOMPLETE` });
      case "continuation_skipped":
        return log(this.scopeOf(this.turnOf(responseId)), "info", "response.withheld", { ...ids, code: str("code") });
      case "response_done": {
        const r = responseId ? this.responses.get(responseId) : undefined;
        if (!r) return;
        const status = str("status") ?? "completed";
        const calls = (str("items") ?? "").split(",").filter((x) => x.startsWith("function_call")).length;
        r.unfinished = false;
        r.hasAudio = (str("items") ?? "").includes("output_audio");
        r.turn.toolsPending += calls;
        this.lastDone = r;
        this.endResponse(r, status === "completed" ? "success" : status === "cancelled" ? "aborted" : "error", status === "completed" ? undefined : (str("reason") ?? status), responseId, status, calls > 0);
        if (status === "cancelled") log(this.scopeOf(r.turn), "info", "response.cancelled", { ...ids, reason: str("reason") });
        else if (status !== "completed") log(this.scopeOf(r.turn), "error", "response.failed", { ...ids, status, reason: str("reason") });
        return;
      }
      case "reply_incomplete":
        return log(this.scopeOf(this.turnOf(responseId)), "warn", "question.recovery", ids);

      case "model_audio_started": {
        const r = responseId ? this.responses.get(responseId) : undefined;
        if (!r || r.playback) return;
        const since = typeof e.sinceSpeechStoppedMs === "number" ? e.sinceSpeechStoppedMs : undefined;
        r.playback = { op: this.open(r.turn, r.turn.op.child("audio.playback", { ...ids, trigger: r.trigger })), since: Date.now() };
        signals.metric("voice_model_first_audio_ms", Date.now() - r.requestedAt, { trigger: r.trigger }, r.op);
        // The first audio that answers this turn; a later reply of the same turn would count the first one's length.
        if (since !== undefined && r.turn.trigger === "speech" && !r.turn.heardModel) { signals.metric("voice_speech_stop_to_model_audio_ms", since, {}, r.turn.op); this.latencies.push(since); }
        r.turn.heardModel = true;
        return;
      }
      case "interruption":
        // Comes right before the audio is reported as cut off.
        this.stopCause = str("reason") ?? null;
        if (this.stopCause !== "speech_detected") log(this.scopeOf(this.latest), "info", "assistant.stopped", { reason: this.stopCause });
        return;
      case "application_change_notice":
        this.signals.metric("form_change_notice", 1, { status: e.status as string }, this.latest?.closed === false ? this.latest.op : this.session);
        return log(this.scopeOf(this.latest?.closed === false ? this.latest : null), "info", "application.notice", { status: str("status") });
      case "speech_filter":
        return log(this.sessionScope, "info", "speech_filter.state", { status: str("status") });
      case "model_audio_delivered":
      case "model_audio_interrupted": {
        const interrupted = e.kind === "model_audio_interrupted";
        const playing = [...this.responses.values()].filter((r) => r.playback && !r.playback.op.ended);
        const cause = this.stopCause ?? "unknown";
        this.stopCause = null;
        for (const r of playing) {
          this.lastPlayed = r;
          this.close(r.turn, r.playback!.op, null, { status: interrupted ? "interrupted" : "delivered" });
          if (!interrupted && r.step && !r.omitted) this.wasAsked(r, r.step);
          if (!interrupted) continue;
          r.turn.op.moment("audio.interruption", { ...ids, cause });
          signals.metric("voice_interruption", 1, { cause }, r.turn.op);
          if (cause === "speech_detected" && this.speech) this.speech.turn.interruptedAssistant = true;
          log(this.scopeOf(r.turn), "info", "assistant.interrupted", { ...ids, cause });
        }
        return;
      }
      case "readback_delivered":
      case "readback_interrupted": {
        const status = e.kind === "readback_delivered" ? "delivered" : "interrupted";
        const turn = responseId ? this.responses.get(responseId)?.turn : undefined;
        (turn?.op ?? this.session).moment("audio.readback", { ...ids, status });
        if (turn) this.touch(turn);
        return signals.metric("readback", 1, { status }, turn?.op ?? this.session);
      }

      case "tool_executed":
      case "tool_skipped": {
        const turn = this.turnOf(responseId) ?? this.current("follow_up");
        const status = e.kind === "tool_skipped" ? "refused" : e.status === "rejected" ? "refused" : (str("status") ?? "executed");
        const tool = knownTool(str("toolName") ?? ""), code = str("code"), callId = str("toolCallId");
        const ms = typeof e.durationMs === "number" ? e.durationMs : undefined;
        turn.toolsPending = Math.max(0, turn.toolsPending - 1);
        this.counts.toolCalls++;
        // Already timed at the backend, except for calls that never got there and for the first-name test.
        if (!callId || !this.tools.has(callId)) this.toolSpan(turn, tool, callId, responseId, ms === undefined ? undefined : new Date(Date.now() - ms)).end({ data: { status, code }, attributes: { success: status !== "refused" } });
        signals.metric("tool_call", 1, { tool, status, code }, turn.op);
        if (ms !== undefined) signals.metric("tool_ms", ms, { tool, status }, turn.op);
        this.touch(turn);
        return log(this.scopeOf(turn), status === "refused" ? "warn" : "info", status === "refused" ? "tool.refused" : status === "replayed" ? "tool.duplicate" : "tool.executed", { ...ids, tool, toolCallId: callId, status, code, durationMs: ms, applicationRevision: e.version as number });
      }
      case "screen_confirmation":
        return signals.metric("confirmation_on_screen", 1, { status: e.status as string }, this.latest?.op ?? this.session);

      case "provider_error": {
        this.providerErrors++;
        const what = str("reason");
        if (what === "gate_resp" && this.requested) {
          this.endResponse(this.requested, "error", str("code"));
          this.requested = null;
        }
        return log(this.scopeOf(this.latest), "error", "provider.error", { code: str("code"), ...(what ? { reason: what } : {}) });
      }
      case "application_error":
      case "controller_error":
        return log(this.scopeOf(this.latest), "error", "runtime.error", { code: str("code") });
      case "sideband_open":
        return log(this.sessionScope, "info", "session.connection", { status: "open" });
      case "sideband_closed":
      case "sideband_error":
        return log(this.sessionScope, "warn", "session.connection", { status: "interrupted" });
      case "call_failed":
        log(this.sessionScope, "error", "session.failed", { code: str("code") });
        return this.finish(str("code") ?? "INTERNAL_ERROR", true);
      case "session_ended":
        return this.finish(str("reason") ?? "client_end", false);
      default:
        return; // Acknowledgements and duplicates without information of their own.
    }
  }

  /** A question or read-back was heard to the end. */
  private wasAsked(r: Response, step: NonNullable<Response["step"]>): void {
    const again = this.lastAsked === step.key;
    this.lastAsked = step.key;
    const status = step.kind === "answer" ? (again ? "asked_again" : "asked") : step.kind === "confirm" || step.kind === "review" ? (again ? "confirmation_asked_again" : "confirmation_asked") : null;
    if (status) this.signals.metric("form_question", 1, { status }, r.turn.op);
  }

  // -------------------------------------------------------------------------
  // Estimated cost

  /** What the call achieved, to relate its cost to. */
  private progress(e: DiagnosticEvent): void {
    const question = `${String(e.recordId ?? "")}/${String(e.fieldId ?? "")}`;
    if (e.kind === "command" && e.status === "saved" && e.fieldId) {
      if (e.code === "confirm" || e.code === "reaffirm") this.ledger.confirm(question);
    } else if (e.kind === "confirmation" && e.code === "AFFIRMED") this.confirmations++;
    else if (e.kind === "context_built" && e.code === "done") this.reachedEnd = true;
    else if (e.kind === "reply_incomplete") this.recoveries++;
    else if (e.kind === "caller" && (e.status === "human" || e.status === "synthetic")) this.traffic = e.status;
  }
  private unpriced(component: "assistant" | "transcription", c: Estimate, at: Operation): void {
    for (const reason of c.reasons) this.signals.metric("cost_unpriced", 1, { component, reason }, at);
  }
  /** False: this transcript was already counted. */
  private transcribed(itemId: string, usage: TokenUsage | null, turn: Turn | undefined | null): boolean {
    const c = this.ledger.transcription({ id: itemId, usage });
    if (!c) return false;
    const at = turn?.op ?? this.session;
    if (c.usd !== null) this.signals.metric("cost_transcription_usd", c.usd, { pricedModel: this.info.transcriptionModel, traffic: this.traffic }, at);
    this.unpriced("transcription", c, at);
    return true;
  }
  /** Prices one reply and returns what its span says about it. */
  private priced(r: Response, id: string, usage: TokenUsage | null, status: string, calledTool: boolean): Data {
    const category = categoryOf({ trigger: r.trigger, step: r.step?.kind ?? null, calledTool });
    const c = this.ledger.response({ id, usage, status, category, instructionCharacters: r.step?.characters });
    if (!c) return {};
    const { traffic } = this, pricedModel = this.info.model;
    if (c.usd !== null) this.signals.metric("cost_response_usd", c.usd, { pricedModel, category, status, traffic }, r.op);
    this.unpriced("assistant", c, r.op);
    for (const kind of LANES) if (c.tokens[kind] > 0) this.signals.metric("cost_tokens", c.tokens[kind], { kind, pricedModel, traffic }, r.op);
    const t = c.tokens, cached = t.input_text_cached + t.input_audio_cached, input = cached + t.input_text + t.input_audio;
    const hit = input ? Math.round((cached / input) * 1000) / 10 : undefined;
    // A count that is known to be too small says nothing about context size or cache.
    if (hit !== undefined && !inputUnknown(c)) {
      this.signals.metric("context_input_tokens", input, { category }, r.op);
      this.signals.metric("cache_hit_percent", hit, { category }, r.op);
    }
    return {
      category, costStatus: c.status, ...(inputUnknown(c) ? { inputReported: usage === null || usage.inputTokens === 0 ? "none" : "part" } : {}), costMicroUsd: micro(c.usd), ...rangeOf(c), pricesVersion: this.ledger.version, cacheHitPercent: hit,
      ...(usage?.totalTokens === undefined ? {} : { totalTokens: usage.totalTokens }),
      ...(usage ? { inputTextTokens: t.input_text, inputTextCachedTokens: t.input_text_cached, inputAudioTokens: t.input_audio, inputAudioCachedTokens: t.input_audio_cached, outputTextTokens: t.output_text, outputAudioTokens: t.output_audio } : {}),
    };
  }
  private sessionCost(ms: number): Data {
    const s = this.ledger.summary(), { traffic } = this, minutes = ms / 60_000;
    if (s.usd !== null) {
      this.signals.metric("cost_session_usd", s.usd, { costStatus: s.status, traffic }, this.session);
      if (minutes > 0) this.signals.metric("cost_session_per_minute_usd", s.usd / minutes, { traffic }, this.session);
      if (s.confirmedFields > 0) this.signals.metric("cost_session_per_confirmed_usd", s.usd / s.confirmedFields, { traffic }, this.session);
    }
    const t = s.tokens, at = (p: number) => { const v = [...this.latencies].sort((a, b) => a - b); return v.length ? Math.round(v[Math.min(v.length - 1, Math.floor((v.length - 1) * p + 0.5))]!) : undefined; };
    return {
      ...(this.latencies.length ? { latencyP50Ms: at(0.5), latencyP90Ms: at(0.9), latencyCount: this.latencies.length } : {}), providerErrors: this.providerErrors,
      costMicroUsd: micro(s.usd), costStatus: s.status, ...rangeOf(s), pricesVersion: this.ledger.version, traffic, durationMs: ms, reachedEnd: this.reachedEnd,
      assistantMicroUsd: micro(s.assistantUsd), transcriptionMicroUsd: micro(s.transcriptionUsd), cancelledMicroUsd: micro(s.cancelledUsd), cancelled: s.cancelled, failed: s.failed, unpriced: s.unpriced, transcriptions: s.transcriptions,
      confirmedFields: s.confirmedFields, confirmations: this.confirmations, recoveries: this.recoveries, maxInputTokens: s.maxInputTokens, inputUnknown: s.inputUnknown,
      ...(this.info.contextMode === "bounded" ? { wholeReplies: [...this.whole.values()].reduce((a, b) => a + b, 0), ...(this.whole.size ? { wholeReasons: [...this.whole].map(([k, n]) => `${k}:${n}`).join(" ") } : {}) } : {}), cacheHitPercent: s.cacheShare === null ? undefined : Math.round(s.cacheShare * 1000) / 10,
      inputTextTokens: t.input_text, inputTextCachedTokens: t.input_text_cached, inputAudioTokens: t.input_audio, inputAudioCachedTokens: t.input_audio_cached, outputTextTokens: t.output_text, outputAudioTokens: t.output_audio,
    };
  }

  private dropSpeech(reason: string) {
    const s = this.speech;
    this.speech = null;
    if (s) this.endTurn(s.turn, reason);
  }

  private startResponse(turn: Turn, trigger: string): Response {
    const op = this.open(turn, turn.op.child("realtime.response", { trigger }, { type: SpanType.MODEL_GENERATION, attributes: { model: this.info.model, provider: "openai", streaming: true } }));
    const r: Response = { turn, op, trigger, requestedAt: Date.now(), playback: null, hasAudio: false, step: this.planned, omitted: false, unfinished: false, selection: {} };
    this.planned = null;
    this.counts.responses++;
    return r;
  }
  private endResponse(r: Response, outcome: "success" | "aborted" | "error", reason?: string, responseId?: string, status?: string, calledTool = false): void {
    if (r.op.ended) return;
    const u = responseId ? this.usages.get(responseId) : undefined;
    if (responseId) this.usages.delete(responseId);
    // A reply the provider never started has no ID and no cost to look up.
    const cost = responseId ? this.priced(r, responseId, u ?? null, status ?? outcome, calledTool) : {};
    this.signals.metric("voice_response_ms", Date.now() - r.requestedAt, { status: status ?? outcome, trigger: r.trigger }, r.op);
    r.op.end({ outcome, reason, data: { status: status ?? outcome, ...cost, ...r.selection }, attributes: { resultType: calledTool ? "tool_selection" : "response_generation", ...(u ? { usage: usageStats(u), // The provider reports 0 input tokens for replies without audio (measured 2026-12-16).
      ...(u.inputTokens === 0 ? { usageIncomplete: true } : {}) } : {}) } });
    r.turn.open.delete(r.op);
    this.touch(r.turn);
  }

  private finish(reason: string, failed: boolean): void {
    if (this.finished) return;
    log(this.sessionScope, "info", "session.ended", { reason, durationMs: Date.now() - this.startedAt, ...this.counts });
    this.finished = true;
    if (this.requested) this.endResponse(this.requested, "aborted", reason);
    this.requested = null;
    this.speech = null;
    for (const t of [...this.turns]) this.endTurn(t, this.idle(t) ? undefined : reason);
    // Replies that had started when the call ended: their usage never arrived.
    for (const [id, r] of this.responses) if (r.unfinished) this.ledger.response({ id, usage: this.usages.get(id) ?? null, status: "aborted", category: categoryOf({ trigger: r.trigger, step: r.step?.kind ?? null, calledTool: false }) });
    const cost = this.sessionCost(Date.now() - this.startedAt);
    this.signals.metric("voice_session_ms", Date.now() - this.startedAt, { reason }, this.session);
    this.session.end({ outcome: failed ? "error" : "success", reason, data: { status: failed ? "failed" : "completed", reason, ...this.counts, ...cost } });
    for (const m of [this.bySeq, this.responses, this.usages, this.tools, this.transcriptions, this.itemTurns]) m.clear();
    this.latest = this.lastDone = this.lastPlayed = null;
  }

  /** For tests: nothing of an ended session may remain. */
  get openTurns(): number {
    return this.turns.size;
  }
}

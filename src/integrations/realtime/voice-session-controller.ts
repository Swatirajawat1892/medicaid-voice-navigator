import type { Executor } from "../../core/harness/executor";
import type { ConfirmationEvidence, UtteranceTurn } from "../../core/harness/confirmation-evidence";
import { applyPresentation } from "../../core/harness/presentation";
import { buildAssistantInstructions } from "../../core/harness/instructions";
import type { TokenLogprob, TranscriptQuality } from "../../core/transcript/quality";
import { evaluateCandidateTurn } from "../../core/transcript/turn-gate";
import { resolveNameEvidence, sameName } from "../../core/harness/name-evidence";
import { transcriptMentionsValue } from "../../core/harness/readback";
import { ERROR_MESSAGES } from "../../core/harness/errors";
import type { TurnContext } from "../../core/harness/operations";
import { VoiceTurnTracker, type ResponseRecord } from "../../core/harness/voice-turn-tracker";
import { randomUUID } from "node:crypto";
import type { ApplicationStateRepository } from "../../core/state/repository";
import type { TrustedScope } from "../../core/state/types";

/** Metadata-only timeline entry. Never contains audio, transcripts or values. */
export interface TimelineEntry {
  seq: number;
  /** ms since session creation, measured on the backend when the event was received. */
  atMs: number;
  kind: string;
  responseId?: string;
  turnId?: string;
  itemId?: string;
  toolCallId?: string;
  toolName?: string;
  status?: string;
  reason?: string;
  code?: string;
  durationMs?: number;
  version?: number;
  /** For response_done: output item types and content kinds (metadata only, no content). */
  items?: string;
  /** For audio_started: ms from the last speech_stopped receipt (backend-observed, not playback). */
  sinceSpeechStoppedMs?: number;
}

/** Metadata-only diagnostics for one committed user audio turn (no transcript text). */
export interface InputTurnDiagnostics {
  turnId: string;
  itemId: string;
  committedAtMs: number;
  speechMs: number | null;
  transcriptStatus: "pending" | "completed" | "failed" | "timeout";
  transcriptLatencyMs: number | null;
  minTokenProb: number | null;
  qualityFlags: string[];
  decision: "pending" | "accepted" | "rejected" | "clarify";
  reason: string | null;
  interruptedAssistant: boolean;
  responseId: string | null;
  itemState: "in_context" | "delete_requested" | "deleted" | "delete_failed" | "replaced_by_text";
  /** Text input mode: replacement progress (delete ack -> create ack). */
  textReplace: "none" | "deleting" | "creating" | "ready" | "failed";
  /** The response forced propose_answers (a name statement was detected). */
  forcedPropose: boolean;
}

type ServerEvent = { type: string; [k: string]: unknown };
type FunctionCallItem = { type: "function_call"; name: string; arguments: string; call_id?: string; status?: string };
type ResponseKind = "greeting" | "turn" | "clarify" | "resume" | "continuation";

interface Candidate {
  seq: number;
  itemId: string;
  committedAtMs: number;
  speechMs: number | null;
  transcriptStatus: InputTurnDiagnostics["transcriptStatus"];
  transcriptAtMs: number | null;
  /** In memory only; never logged, persisted or sent to the browser. */
  transcript: string | null;
  logprobs: TokenLogprob[] | null;
  quality: TranscriptQuality | null;
  decision: InputTurnDiagnostics["decision"];
  reason: string | null;
  interruptedAssistant: boolean;
  /** A response was requested for this turn, or a newer turn superseded it. */
  handled: boolean;
  responseId: string | null;
  itemState: InputTurnDiagnostics["itemState"];
  timer: ReturnType<typeof setTimeout> | null;
  textReplace: InputTurnDiagnostics["textReplace"];
  textItemId: string | null;
  replaceTimer: ReturnType<typeof setTimeout> | null;
  forcedPropose: boolean;
}

const MAX_TIMELINE = 300;
const MAX_CANDIDATES = 20;
const MAX_ORPHANS = 10;
/** Max wait for each provider acknowledgement while replacing audio with text. */
const REPLACE_ACK_TIMEOUT_MS = 3000;
/** After this many failed name proposals in a row, offer typed input. */
export const NAME_ATTEMPTS_BEFORE_TYPED_OFFER = 2;

/** Appended to the session instructions for gate-initiated responses (no tools). */
export const CLARIFY_NOTE =
  "Input check: the user's last audio was unclear and has been discarded. You did not hear any words from it. Say briefly that you did not catch that and ask the user to repeat it (they can also spell the name, or type it on screen). Do not guess what they said, do not mention any name or value from it, and do not call tools.";
export const RESUME_NOTE =
  "Input check: background noise, not the user, interrupted your last reply, and it has been discarded. Briefly repeat your last question. Do not treat the noise as an answer and do not call tools.";

export interface ControllerDeps {
  scope: TrustedScope;
  repo: ApplicationStateRepository;
  execute: Executor;
  /** Returns false if the event could not be sent (sideband not open). */
  send: (event: Record<string, unknown>) => unknown;
  clock: () => number; // ms since session creation
  /** Max wait for a user transcript (gate decision, or evidence in "off" mode). */
  transcriptWaitMs?: number;
  /** "guarded" (default): server input gate. "off": VAD auto-responds (TASK-002.1). */
  gate?: "guarded" | "off";
  /** Guarded only: replace an accepted audio item with its transcript text. */
  inputMode?: "audio" | "text";
}

/**
 * Consumes Realtime server events (from the sideband) in order. Executes only
 * finalized function calls, at response.done, never argument deltas. Calls
 * from cancelled responses or superseded turns are not applied.
 *
 * Guarded mode (TASK-002.2): VAD does not create responses. Every committed
 * user audio item becomes a candidate turn; when its transcript arrives (or
 * times out) the input gate accepts, rejects or asks to clarify it. Only the
 * newest accepted turn, once every earlier turn is decided, gets exactly one
 * response. Rejected and clarify items are deleted from the model context.
 */
export class VoiceSessionController {
  readonly tracker = new VoiceTurnTracker();
  readonly timeline: TimelineEntry[] = [];
  private seq = 0;
  private queue: Promise<void> = Promise.resolve();
  /** Tool calls run on their own sequential queue so they can wait for
   *  transcripts and gate decisions (which arrive as later events). */
  private toolQueue: Promise<void> = Promise.resolve();
  private lastSpeechStoppedAt: number | null = null;
  private readonly gate: "guarded" | "off";
  private readonly inputMode: "audio" | "text";
  private readonly waitMs: number;
  private closed = false;

  private readonly candidates = new Map<string, Candidate>(); // by item_id, insertion = seq order
  private readonly orphanTranscripts = new Map<string, { status: "completed" | "failed"; transcript: string | null; logprobs: TokenLogprob[] | null }>();
  private readonly waiters: Array<() => void> = [];
  private speechActive = false;
  private speechStartAudioMs: number | null = null;
  private speechEndAudioMs: number | null = null;
  private assistantInterrupted = false;
  private clarifyStreak = 0;
  private resumeUsed = false;
  private greetingRequested = false;
  private responseActive = false;
  private responsePending: { kind: ResponseKind; candidate: Candidate | null; eventId: string } | null = null;
  private pendingContinuation: string | null = null;
  /** Consecutive propose_answers rejections (evidence or spelling). */
  private nameFailures = 0;
  /** The user typed a value on screen; the model should read it back. */
  private uiFollowUp = false;
  private eventCounter = 0;
  /** Provider-reported effective input config (from session.created/updated). */
  providerAudio: Record<string, unknown> | null = null;

  constructor(private readonly deps: ControllerDeps) {
    this.gate = deps.gate ?? "off";
    this.inputMode = deps.inputMode ?? "audio";
    this.waitMs = deps.transcriptWaitMs ?? 3000;
  }

  get guarded(): boolean {
    return this.gate === "guarded";
  }

  /** Resolves when all queued events and tool calls have been processed. */
  async idle(): Promise<void> {
    let before: [Promise<void>, Promise<void>];
    do {
      before = [this.queue, this.toolQueue];
      await Promise.all(before);
    } while (before[0] !== this.queue || before[1] !== this.toolQueue);
  }

  /** Enqueue an event; processing is strictly sequential. */
  handle(event: ServerEvent): Promise<void> {
    this.queue = this.queue.then(() => this.process(event)).catch(() => {
      this.record({ kind: "controller_error", code: "INTERNAL_ERROR" });
    });
    return this.queue;
  }

  record(entry: Omit<TimelineEntry, "seq" | "atMs">): void {
    this.timeline.push({ seq: ++this.seq, atMs: Math.round(this.deps.clock()), ...entry });
    if (this.timeline.length > MAX_TIMELINE) this.timeline.splice(0, this.timeline.length - MAX_TIMELINE);
  }

  /** Opening turn (AI disclosure + first question): requested once per session. */
  requestGreeting(): void {
    if (this.greetingRequested || this.closed) return;
    this.greetingRequested = true;
    this.record({ kind: "greeting_requested" });
    void this.requestResponse("greeting", null);
  }

  /** After on-screen input: one response so the model reads the value back. */
  requestUiFollowUp(): void {
    if (this.closed) return;
    if (!this.guarded) {
      if (this.deps.send({ type: "response.create" }) !== false) this.record({ kind: "response_requested", reason: "ui_follow_up" });
      return;
    }
    this.uiFollowUp = true;
    void this.handle({ type: "gate.flush" });
  }

  /** Session ended: no further sends, no pending timers. */
  close(): void {
    this.closed = true;
    for (const c of this.candidates.values()) {
      if (c.timer) clearTimeout(c.timer);
      if (c.replaceTimer) clearTimeout(c.replaceTimer);
    }
    this.wakeAll();
  }

  inputTurns(): InputTurnDiagnostics[] {
    return [...this.candidates.values()].map((c) => ({
      turnId: `turn_${c.seq}`,
      itemId: c.itemId,
      committedAtMs: c.committedAtMs,
      speechMs: c.speechMs,
      transcriptStatus: c.transcriptStatus,
      transcriptLatencyMs: c.transcriptAtMs === null ? null : c.transcriptAtMs - c.committedAtMs,
      minTokenProb: c.quality?.minTokenProb === null || c.quality?.minTokenProb === undefined ? null : Math.round(c.quality.minTokenProb * 1000) / 1000,
      qualityFlags: c.quality?.reasons ?? [],
      decision: c.decision,
      reason: c.reason,
      interruptedAssistant: c.interruptedAssistant,
      responseId: c.responseId,
      itemState: c.itemState,
      textReplace: c.textReplace,
      forcedPropose: c.forcedPropose,
    }));
  }

  private async process(event: ServerEvent): Promise<void> {
    const str = (k: string) => (typeof event[k] === "string" ? (event[k] as string) : undefined);
    const num = (k: string) => (typeof event[k] === "number" ? (event[k] as number) : null);
    switch (event.type) {
      case "session.created":
      case "session.updated": {
        const input = (event.session as { audio?: { input?: Record<string, unknown> } } | undefined)?.audio?.input;
        if (input) {
          const t = input.transcription as { model?: string; prompt?: string } | null | undefined;
          this.providerAudio = {
            turn_detection: input.turn_detection ?? null,
            noise_reduction: input.noise_reduction ?? null,
            transcription: t ? { model: t.model ?? null, prompt: t.prompt ? "set" : "none" } : null,
          };
        }
        this.record({ kind: event.type });
        return;
      }
      case "input_audio_buffer.speech_started":
        this.tracker.onSpeechStarted();
        this.speechActive = true;
        this.speechStartAudioMs = num("audio_start_ms");
        this.speechEndAudioMs = null;
        this.record({ kind: "user_speech_started" });
        return;
      case "input_audio_buffer.speech_stopped":
        this.lastSpeechStoppedAt = this.deps.clock();
        this.speechEndAudioMs = num("audio_end_ms");
        this.record({ kind: "user_speech_stopped" });
        return;
      case "input_audio_buffer.committed":
        this.onCommitted(str("item_id"));
        return;
      case "conversation.item.input_audio_transcription.completed":
        await this.onTranscript(str("item_id"), "completed", str("transcript") ?? "", (event.logprobs as TokenLogprob[] | null | undefined) ?? null);
        return;
      case "conversation.item.input_audio_transcription.failed":
        await this.onTranscript(str("item_id"), "failed", null, null);
        return;
      case "gate.transcript_timeout": {
        // Internal event injected by the transcript timer (keeps ordering).
        const c = this.candidates.get(str("item_id") ?? "");
        if (!c || c.transcriptStatus !== "pending") return;
        c.transcriptStatus = "timeout";
        this.record({ kind: "user_transcript_wait_timeout", turnId: `turn_${c.seq}` });
        await this.decide(c);
        return;
      }
      case "gate.flush":
        await this.flush();
        return;
      case "conversation.item.deleted": {
        const c = this.candidates.get(str("item_id") ?? "");
        if (c && c.itemState === "delete_requested") c.itemState = "deleted";
        this.record({ kind: "item_deleted", ...(c ? { turnId: `turn_${c.seq}` } : {}) });
        if (c?.textReplace === "deleting") await this.createTextItem(c);
        return;
      }
      case "conversation.item.added":
      case "conversation.item.created": {
        // Acknowledgement of our replacement text item (client-chosen id).
        const id = (event.item as { id?: string } | undefined)?.id;
        const c = id ? [...this.candidates.values()].find((x) => x.textItemId === id) : undefined;
        if (!c) return;
        if (c.textReplace === "creating") {
          if (c.replaceTimer) clearTimeout(c.replaceTimer);
          c.replaceTimer = null;
          c.textReplace = "ready";
          c.itemState = "replaced_by_text";
          this.record({ kind: "item_replaced_by_text", turnId: `turn_${c.seq}` });
          await this.flush();
        } else if (c.textReplace === "failed") {
          // Created after we gave up: remove it so nothing unverified stays in context.
          this.deps.send({ type: "conversation.item.delete", item_id: id, event_id: `gate_dtx_${c.itemId}` });
          this.record({ kind: "late_text_item_deleted", turnId: `turn_${c.seq}` });
        }
        return;
      }
      case "gate.replace_timeout": {
        const c = this.candidates.get(str("item_id") ?? "");
        const stage = str("stage");
        if (c && ((stage === "delete" && c.textReplace === "deleting") || (stage === "create" && c.textReplace === "creating"))) {
          await this.failReplace(c, `${stage}_timeout`);
        }
        return;
      }
      case "response.created": {
        const response = event.response as { id?: string } | undefined;
        if (!response?.id) return;
        const state = await this.deps.repo.getState(this.deps.scope.sessionId);
        const record = this.tracker.onResponseCreated(response.id, state?.version ?? 0);
        this.responseActive = true;
        const pending = this.responsePending;
        this.responsePending = null;
        if (pending?.candidate) pending.candidate.responseId = response.id;
        this.record({
          kind: "response_created",
          responseId: response.id,
          turnId: `turn_${record.basisUserTurnSeq}`,
          version: record.versionAtStart,
          ...(pending ? { reason: pending.kind } : {}),
        });
        return;
      }
      case "response.done":
        await this.onResponseDone(event.response as ResponseDone | undefined);
        return;
      case "output_audio_buffer.started": {
        const responseId = str("response_id");
        if (!responseId) return;
        this.tracker.onPlaybackStarted(responseId);
        const since = this.lastSpeechStoppedAt === null ? undefined : Math.round(this.deps.clock() - this.lastSpeechStoppedAt);
        this.record({ kind: "model_audio_started", responseId, ...(since !== undefined ? { sinceSpeechStoppedMs: since } : {}) });
        return;
      }
      case "output_audio_buffer.stopped":
        await this.onBufferEnded(str("response_id"), "delivered");
        return;
      case "output_audio_buffer.cleared":
        if (this.speechActive) this.assistantInterrupted = true;
        await this.onBufferEnded(str("response_id"), "interrupted");
        return;
      case "conversation.item.truncated":
        this.record({ kind: "assistant_audio_truncated" });
        return;
      case "error": {
        const err = event.error as { type?: string; code?: string | null; event_id?: string | null } | undefined;
        const code = String(err?.code ?? err?.type ?? "unknown").slice(0, 64);
        const eventId = typeof err?.event_id === "string" ? err.event_id : "";
        if (eventId && this.responsePending?.eventId === eventId) this.responsePending = null;
        const failedDelete = eventId.startsWith("gate_del_") ? [...this.candidates.values()].find((c) => eventId === `gate_del_${c.itemId}`) : undefined;
        if (failedDelete) failedDelete.itemState = "delete_failed";
        const failedCreate = eventId.startsWith("gate_txt_") ? [...this.candidates.values()].find((c) => eventId === `gate_txt_${c.itemId}`) : undefined;
        if (failedDelete?.textReplace === "deleting") await this.failReplace(failedDelete, "delete_failed");
        if (failedCreate?.textReplace === "creating") await this.failReplace(failedCreate, "create_failed");
        // No immediate retry (a refused response.create could loop); the next
        // response.done or gate decision flushes again.
        this.record({ kind: "provider_error", code, ...(eventId ? { reason: eventId.replace(/_[A-Za-z0-9-]+$/, "") } : {}) });
        return;
      }
      default:
        return; // deltas, transcripts, rate limits: not needed server-side
    }
  }

  // ---------------------------------------------------------------------------
  // Candidate turns and the input gate

  private onCommitted(itemId: string | undefined) {
    if (!itemId) {
      this.tracker.onUserTurnCommitted();
      this.record({ kind: "user_turn_committed", code: "NO_ITEM_ID" });
      return;
    }
    if (this.candidates.has(itemId)) {
      this.record({ kind: "duplicate_commit_ignored", turnId: `turn_${this.candidates.get(itemId)!.seq}` });
      return;
    }
    const seq = this.tracker.onUserTurnCommitted();
    const speechMs =
      this.speechStartAudioMs !== null && this.speechEndAudioMs !== null && this.speechEndAudioMs >= this.speechStartAudioMs
        ? this.speechEndAudioMs - this.speechStartAudioMs
        : null;
    const c: Candidate = {
      seq,
      itemId,
      committedAtMs: Math.round(this.deps.clock()),
      speechMs,
      transcriptStatus: "pending",
      transcriptAtMs: null,
      transcript: null,
      logprobs: null,
      quality: null,
      decision: "pending",
      reason: null,
      interruptedAssistant: this.assistantInterrupted,
      handled: false,
      responseId: null,
      itemState: "in_context",
      timer: null,
      textReplace: "none",
      textItemId: null,
      replaceTimer: null,
      forcedPropose: false,
    };
    this.assistantInterrupted = false;
    this.speechActive = false;
    this.speechStartAudioMs = null;
    this.speechEndAudioMs = null;
    this.candidates.set(itemId, c);
    this.trimCandidates();
    this.record({ kind: "user_turn_committed", turnId: `turn_${seq}`, itemId, ...(speechMs !== null ? { durationMs: speechMs } : {}) });

    const orphan = this.orphanTranscripts.get(itemId);
    if (orphan) {
      // Out-of-order: the transcript arrived before the commit.
      this.orphanTranscripts.delete(itemId);
      this.record({ kind: "transcript_before_commit", turnId: `turn_${seq}` });
      void this.handle({ type: orphan.status === "completed" ? "conversation.item.input_audio_transcription.completed" : "conversation.item.input_audio_transcription.failed", item_id: itemId, transcript: orphan.transcript, logprobs: orphan.logprobs });
      return;
    }
    c.timer = setTimeout(() => void this.handle({ type: "gate.transcript_timeout", item_id: itemId }), this.waitMs);
    c.timer.unref?.();
  }

  private async onTranscript(itemId: string | undefined, status: "completed" | "failed", transcript: string | null, logprobs: TokenLogprob[] | null) {
    if (!itemId) return;
    const c = this.candidates.get(itemId);
    if (!c) {
      this.orphanTranscripts.set(itemId, { status, transcript, logprobs });
      while (this.orphanTranscripts.size > MAX_ORPHANS) this.orphanTranscripts.delete(this.orphanTranscripts.keys().next().value as string);
      return;
    }
    if (c.transcriptStatus !== "pending") {
      this.record({ kind: c.transcriptStatus === "timeout" ? "late_transcript_ignored" : "duplicate_transcript_ignored", turnId: `turn_${c.seq}` });
      return;
    }
    if (c.timer) clearTimeout(c.timer);
    c.timer = null;
    c.transcriptStatus = status;
    c.transcriptAtMs = Math.round(this.deps.clock());
    c.transcript = transcript;
    c.logprobs = logprobs;
    await this.decide(c);
  }

  private async decide(c: Candidate) {
    const result = evaluateCandidateTurn({
      status: c.transcriptStatus === "pending" ? "timeout" : c.transcriptStatus,
      transcript: c.transcript,
      logprobs: c.logprobs,
      speechMs: c.speechMs,
    });
    c.quality = result.quality;
    let decision: Candidate["decision"] = result.decision === "accept" ? "accepted" : result.decision === "reject" ? "rejected" : "clarify";
    let reason = result.reason;
    if (this.guarded && decision === "clarify" && this.clarifyStreak >= 1) {
      // Never ask twice in a row without an accepted turn in between.
      decision = "rejected";
      reason = `clarify_limit:${reason}`;
    }
    c.decision = decision;
    c.reason = reason;
    this.record({
      kind: c.transcriptStatus === "failed" ? "user_transcript_failed" : "user_transcript",
      turnId: `turn_${c.seq}`,
      ...(result.quality?.uncertain ? { code: result.quality.reasons.join(",").slice(0, 64) } : {}),
    });
    this.record({ kind: this.guarded ? "turn_decided" : "turn_assessed", turnId: `turn_${c.seq}`, status: decision, reason });
    this.wakeAll();
    if (!this.guarded) return;

    if (decision === "accepted") {
      this.clarifyStreak = 0;
      this.resumeUsed = false;
      if (this.inputMode === "text") this.replaceWithText(c);
    } else {
      this.deleteItem(c);
      if (decision === "clarify") this.clarifyStreak += 1;
    }
    await this.flush();
  }

  private deleteItem(c: Candidate, retry = false) {
    if ((c.itemState !== "in_context" && !(retry && c.itemState === "delete_failed")) || this.closed) return;
    const ok = this.deps.send({ type: "conversation.item.delete", item_id: c.itemId, event_id: `gate_del_${c.itemId}` });
    c.itemState = ok === false ? "delete_failed" : "delete_requested";
    this.record({ kind: "item_delete_requested", turnId: `turn_${c.seq}`, ...(ok === false ? { code: "SEND_FAILED" } : {}) });
  }

  /**
   * Text input mode: the validated transcript replaces the audio item, never
   * both. Strictly sequenced on provider acknowledgements:
   * delete audio -> conversation.item.deleted -> create text item (our id) ->
   * conversation.item.added -> the turn may get its one response (flush).
   * Any failure or timeout never falls back to the audio: the turn becomes a
   * clarify (the assistant asks the user to repeat).
   */
  private replaceWithText(c: Candidate) {
    if (this.closed || !c.transcript) return;
    if (c.itemState !== "in_context") {
      void this.failReplace(c, "audio_item_unavailable");
      return;
    }
    const ok = this.deps.send({ type: "conversation.item.delete", item_id: c.itemId, event_id: `gate_del_${c.itemId}` });
    if (ok === false) {
      c.textReplace = "failed";
      c.decision = "clarify";
      c.reason = "text_replace_failed:send_failed";
      return;
    }
    c.itemState = "delete_requested";
    c.textReplace = "deleting";
    this.armReplaceTimer(c, "delete");
    this.record({ kind: "item_delete_requested", turnId: `turn_${c.seq}`, reason: "text_mode" });
  }

  private async createTextItem(c: Candidate) {
    if (c.replaceTimer) clearTimeout(c.replaceTimer);
    c.replaceTimer = null;
    if (this.closed) return;
    c.textItemId = `gtx_${c.seq}_${randomUUID().slice(0, 8)}`;
    const ok = this.deps.send({
      type: "conversation.item.create",
      event_id: `gate_txt_${c.itemId}`,
      item: { id: c.textItemId, type: "message", role: "user", content: [{ type: "input_text", text: c.transcript }] },
    });
    if (ok === false) return this.failReplace(c, "send_failed");
    c.textReplace = "creating";
    this.armReplaceTimer(c, "create");
  }

  private armReplaceTimer(c: Candidate, stage: "delete" | "create") {
    if (c.replaceTimer) clearTimeout(c.replaceTimer);
    c.replaceTimer = setTimeout(() => void this.handle({ type: "gate.replace_timeout", item_id: c.itemId, stage }), REPLACE_ACK_TIMEOUT_MS);
    c.replaceTimer.unref?.();
  }

  private async failReplace(c: Candidate, why: string) {
    if (c.replaceTimer) clearTimeout(c.replaceTimer);
    c.replaceTimer = null;
    c.textReplace = "failed";
    c.decision = "clarify";
    c.reason = `text_replace_failed:${why}`;
    c.handled = false;
    // Never leave the unverified audio in context.
    if (c.itemState === "in_context" || c.itemState === "delete_failed") this.deleteItem(c, true);
    this.record({ kind: "text_replace_failed", turnId: `turn_${c.seq}`, reason: why });
    await this.flush();
  }

  /**
   * Requests at most one response, for the newest non-rejected turn, once
   * nothing is pending: no speech in progress, every committed turn decided,
   * no response active or requested. A tool continuation runs only if no newer
   * user turn superseded it.
   */
  private async flush() {
    if (!this.guarded || this.closed) return;
    if (this.speechActive || this.responseActive || this.responsePending) return;
    const all = [...this.candidates.values()];
    if (all.some((c) => c.decision === "pending" || c.textReplace === "deleting" || c.textReplace === "creating")) return;
    const latest = [...all].reverse().find((c) => c.decision !== "rejected");
    if (latest && !latest.handled) {
      for (const c of all) if (c.seq <= latest.seq) c.handled = true;
      this.pendingContinuation = null;
      await this.requestResponse(latest.decision === "accepted" ? "turn" : "clarify", latest);
      return;
    }
    // Newest turns were all rejected. If one cut the assistant off, ask it to
    // repeat its question once (instead of leaving the user in silence).
    const newestRejected = [...all].reverse().find((c) => !c.handled);
    if (newestRejected) {
      for (const c of all) c.handled = true;
      if (all.some((c) => c.seq >= newestRejected.seq && c.interruptedAssistant) && !this.resumeUsed) {
        this.resumeUsed = true;
        this.pendingContinuation = null;
        await this.requestResponse("resume", newestRejected);
        return;
      }
    }
    if (this.uiFollowUp) {
      this.uiFollowUp = false;
      this.pendingContinuation = null;
      await this.requestResponse("continuation", null);
      return;
    }
    if (this.pendingContinuation) {
      const responseId = this.pendingContinuation;
      this.pendingContinuation = null;
      if (this.supersededGuarded(responseId)) {
        this.record({ kind: "continuation_skipped", responseId, code: "SUPERSEDED" });
        return;
      }
      await this.requestResponse("continuation", null, responseId);
    }
  }

  private async requestResponse(kind: ResponseKind, candidate: Candidate | null, forResponseId?: string): Promise<void> {
    if (this.closed) return;
    const eventId = `gate_resp_${++this.eventCounter}`;
    let response: Record<string, unknown> | undefined;
    if (kind === "clarify" || kind === "resume") {
      const state = await this.deps.repo.getState(this.deps.scope.sessionId);
      response = {
        instructions: `${buildAssistantInstructions("voice", state)}\n\n${kind === "clarify" ? CLARIFY_NOTE : RESUME_NOTE}`,
        tool_choice: "none",
      };
    } else if (kind === "turn" && candidate && (await this.shouldForcePropose(candidate))) {
      // The user stated or spelled a name: the response must be the tool call
      // itself, so nothing is spoken before the result (no "I'll record that…").
      candidate.forcedPropose = true;
      response = { tool_choice: { type: "function", name: "propose_answers" } };
    }
    const ok = this.deps.send({ type: "response.create", event_id: eventId, ...(response ? { response } : {}) });
    if (ok === false) {
      this.record({ kind: "response_request_dropped", code: kind });
      return;
    }
    if (this.guarded) this.responsePending = { kind, candidate, eventId };
    this.record({
      kind: "response_requested",
      reason: candidate?.forcedPropose && kind === "turn" ? "turn:forced_propose" : kind,
      ...(candidate ? { turnId: `turn_${candidate.seq}` } : {}),
      ...(forResponseId ? { responseId: forResponseId } : {}),
    });
  }

  /**
   * True when the accepted answer contains an explicit name statement or
   * spelling for the (unconfirmed) first name, and it is not simply repeating
   * the pending proposal (e.g. "Yes, Maria" while confirming).
   */
  private async shouldForcePropose(c: Candidate): Promise<boolean> {
    const state = await this.deps.repo.getState(this.deps.scope.sessionId);
    const answer = state?.answers["applicant.first_name"];
    if (!answer || answer.status === "confirmed") return false;
    const turns = [...this.candidates.values()]
      .filter((x) => x.seq <= c.seq && x.decision === "accepted" && x.transcriptStatus === "completed" && x.transcript)
      .map((x) => ({ userTurnSeq: x.seq, transcript: x.transcript!, logprobs: x.logprobs }));
    const r = resolveNameEvidence(turns);
    if (r.status !== "resolved" && r.status !== "ambiguous") return false;
    if (r.statement === "bare") return false;
    if (r.status === "resolved" && answer.proposed && sameName(answer.proposed.value, r.candidate!)) return false;
    return true;
  }

  /** Guarded staleness: a newer user turn that was not rejected (or still pending). */
  private supersededGuarded(responseId: string): boolean {
    const basis = this.tracker.getResponse(responseId)?.basisUserTurnSeq;
    if (basis === undefined) return true;
    return this.speechActive || [...this.candidates.values()].some((c) => c.seq > basis && c.decision !== "rejected");
  }

  private waitForDecisions(timeoutMs: number): Promise<void> {
    const pending = () =>
      this.speechActive || [...this.candidates.values()].some((c) => c.decision === "pending" || c.textReplace === "deleting" || c.textReplace === "creating");
    if (!pending() || this.closed) return Promise.resolve();
    return new Promise((resolve) => {
      const end = Date.now() + timeoutMs;
      const check = () => {
        if (!pending() || this.closed || Date.now() >= end) {
          clearTimeout(timer);
          resolve();
          return;
        }
        this.waiters.push(check);
      };
      const timer = setTimeout(() => {
        this.record({ kind: "decision_wait_timeout" });
        resolve();
      }, timeoutMs);
      timer.unref?.();
      this.waiters.push(check);
    });
  }

  private wakeAll() {
    const list = this.waiters.splice(0);
    for (const fn of list) fn();
  }

  private trimCandidates() {
    while (this.candidates.size > MAX_CANDIDATES) {
      const oldest = this.candidates.keys().next().value as string;
      const c = this.candidates.get(oldest)!;
      if (c.timer) clearTimeout(c.timer);
      this.candidates.delete(oldest);
    }
  }

  // ---------------------------------------------------------------------------
  // Responses, playback and tools

  /** Buffer-level playback resolution (see VoiceTurnTracker). */
  private async onBufferEnded(eventResponseId: string | undefined, outcome: "delivered" | "interrupted") {
    const records = outcome === "delivered" ? this.tracker.onBufferStopped() : this.tracker.onBufferCleared();
    this.record({ kind: outcome === "delivered" ? "model_audio_delivered" : "model_audio_interrupted", ...(eventResponseId ? { responseId: eventResponseId } : {}) });
    const userTurnSeq = this.tracker.currentUserTurnSeq;
    for (const r of records) {
      if (outcome === "delivered" && r.readBackProposalIds.length === 0) continue; // not a read-back
      const affected = await this.deps.repo.transact(this.deps.scope.sessionId, (d) =>
        applyPresentation(d.state, {
          outcome,
          versionAtResponseStart: r.versionAtStart,
          userTurnSeq,
          ...(outcome === "delivered" ? { onlyProposalIds: r.readBackProposalIds } : {}),
        }),
      );
      if (affected.length) {
        this.record({ kind: outcome === "delivered" ? "readback_delivered" : "readback_interrupted", responseId: r.responseId });
      }
    }
  }

  private async onResponseDone(response: ResponseDone | undefined) {
    if (!response?.id) return;
    this.responseActive = false;
    const status = (response.status ?? "completed") as ResponseRecord["status"];
    if (status !== "completed" && this.speechActive) this.assistantInterrupted = true;
    // Audio presence and read-back detection from the response's own transcript
    // (in memory only; never stored or logged).
    const contents = (response.output ?? []).flatMap((i) => (Array.isArray(i.content) ? (i.content as { type?: string; transcript?: string; text?: string }[]) : []));
    const hasAudio = contents.some((c) => c.type === "output_audio");
    const transcript = contents.map((c) => c.transcript ?? c.text ?? "").join(" ");
    const state = await this.deps.repo.getState(this.deps.scope.sessionId);
    const readBackProposalIds = Object.values(state?.answers ?? {})
      .map((a) => a.proposed)
      .filter((p): p is NonNullable<typeof p> => p !== null && p.status === "pending" && transcriptMentionsValue(transcript, p.value))
      .map((p) => p.proposalId);
    this.tracker.onResponseDone(response.id, status, { hasAudio, readBackProposalIds });
    const items = (response.output ?? [])
      .map((i) => {
        const content = Array.isArray(i.content) ? (i.content as { type?: string }[]).map((c) => c.type).join("+") : "";
        return content ? `${i.type}:${content}` : String(i.type);
      })
      .join(",");
    this.record({
      kind: "response_done",
      responseId: response.id,
      status,
      items: items || "none",
      ...(readBackProposalIds.length ? { code: "READS_BACK_PROPOSAL" } : {}),
      ...(response.status_details?.reason ? { reason: response.status_details.reason } : {}),
    });

    const calls = (response.output ?? []).filter((i): i is FunctionCallItem => i?.type === "function_call");
    if (calls.length === 0) {
      await this.flush();
      return;
    }
    const responseId = response.id;
    this.toolQueue = this.toolQueue
      .then(() => this.runCalls(responseId, status, calls))
      .catch(() => this.record({ kind: "controller_error", code: "INTERNAL_ERROR" }));
  }

  private turnContextFor(responseId: string): TurnContext {
    const turn = this.tracker.turnContext(responseId);
    // Guarded: only a newer turn the gate did not reject supersedes this call,
    // so background noise cannot fence a legitimate call.
    return this.guarded && turn.userTurnSeq >= 0 ? { ...turn, stale: this.supersededGuarded(responseId) } : turn;
  }

  private async runCalls(responseId: string, status: ResponseRecord["status"], calls: FunctionCallItem[]) {
    const response = { id: responseId };
    let anyApplied = false;
    if (this.guarded) await this.waitForDecisions(this.waitMs + 500);
    for (const call of calls) {
      const callId = call.call_id ?? "";
      const completed = status === "completed" && (call.status === undefined || call.status === "completed");
      if (!completed) {
        // Fenced: the response was cancelled (e.g. user barged in). Not executed.
        this.sendOutput(callId, { ok: false, tool: call.name, code: "RESPONSE_CANCELLED", message: ERROR_MESSAGES.RESPONSE_CANCELLED });
        this.record({ kind: "tool_skipped", responseId: response.id, toolCallId: callId, toolName: call.name, code: "RESPONSE_CANCELLED" });
        const version = (await this.deps.repo.getState(this.deps.scope.sessionId))?.version ?? -1;
        await this.deps.repo.appendEvent(this.deps.scope.sessionId, {
          eventId: `evt_${randomUUID()}`,
          sessionId: this.deps.scope.sessionId,
          applicationId: this.deps.scope.applicationId,
          channel: "voice",
          turnId: this.tracker.turnContext(response.id).turnId,
          responseId: response.id,
          toolCallId: callId.slice(0, 128),
          toolName: call.name === "propose_answers" || call.name === "confirm_answers" ? call.name : "unknown",
          outcome: "rejected",
          code: "RESPONSE_CANCELLED",
          fieldIds: [],
          evidence: null,
          versionBefore: version,
          versionAfter: version,
          durationMs: 0,
          at: new Date().toISOString(),
        });
        continue;
      }
      const evidence = call.name === "confirm_answers" || call.name === "propose_answers" ? await this.utteranceEvidence(response.id) : undefined;
      const { result, event } = await this.deps.execute({
        scope: this.deps.scope,
        toolName: call.name,
        rawArguments: call.arguments,
        toolCallId: callId,
        turn: this.turnContextFor(response.id), // computed after the wait: newer speech => stale
        ...(evidence ? { evidence } : {}),
      });
      let output: unknown = result;
      if (call.name === "propose_answers") {
        if (result.ok) this.nameFailures = 0;
        else if (result.code.startsWith("PROPOSAL_")) {
          this.nameFailures += 1;
          if (this.nameFailures >= NAME_ATTEMPTS_BEFORE_TYPED_OFFER) {
            output = {
              ...result,
              offerTypedInput: true,
              message: `${result.message} This was attempt ${this.nameFailures}. Do not just ask again: offer to let the user type the name in the box on screen, or spell it slowly.`,
            };
          }
        }
      }
      this.sendOutput(callId, output);
      this.record({
        kind: "tool_executed",
        responseId: response.id,
        turnId: event.turnId,
        toolCallId: callId,
        toolName: event.toolName,
        status: event.outcome,
        ...(event.code ? { code: event.code } : {}),
        ...(event.evidence ? { reason: event.evidence } : {}),
        durationMs: event.durationMs,
        version: event.versionAfter,
      });
      if (event.code !== "STALE_TURN") anyApplied = true;
    }

    if (!anyApplied) return;
    if (this.guarded) {
      // The model must continue (read back, or react to a rejection) unless a
      // newer accepted turn supersedes it; flush() decides once all is settled.
      this.pendingContinuation = response.id;
      await this.flush();
      return;
    }
    // Off mode: continue only if the user has not started a newer turn;
    // otherwise VAD will create the next response for the user's new words.
    if (!this.tracker.isStale(response.id)) {
      const ok = this.deps.send({ type: "response.create" });
      if (ok !== false) this.record({ kind: "response_requested", responseId: response.id, reason: "continuation" });
    }
  }

  /**
   * Evidence = the user's own transcribed turns up to the turn this response
   * answers. Guarded: only gate-accepted turns (rejected and clarify turns are
   * excluded; still-pending turns count as missing). Off: waits (bounded) for
   * the basis turn's transcript; anything missing evaluates as uncertain.
   */
  private async utteranceEvidence(responseId: string): Promise<ConfirmationEvidence> {
    const basis = this.tracker.getResponse(responseId)?.basisUserTurnSeq ?? 0;
    const basisCandidate = [...this.candidates.values()].find((c) => c.seq === basis);
    if (!this.guarded && basisCandidate && basisCandidate.transcriptStatus === "pending") {
      await this.waitForTranscript(basisCandidate, this.waitMs);
    }
    const turns: UtteranceTurn[] = [...this.candidates.values()]
      .filter((c) => c.seq <= basis)
      .filter((c) => !this.guarded || c.decision === "accepted" || c.decision === "pending")
      .map((c) => ({
        userTurnSeq: c.seq,
        status: c.transcriptStatus === "completed" && (!this.guarded || c.decision === "accepted") ? "completed" : c.transcriptStatus === "failed" ? "failed" : "missing",
        transcript: c.transcriptStatus === "completed" ? c.transcript : null,
        quality: c.quality,
        logprobs: c.logprobs,
      }));
    return { kind: "utterances", turns };
  }

  private waitForTranscript(c: Candidate, timeoutMs: number): Promise<void> {
    if (c.transcriptStatus !== "pending" || this.closed) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.record({ kind: "user_transcript_wait_timeout" });
        resolve();
      }, timeoutMs);
      timer.unref?.();
      const check = () => {
        if (c.transcriptStatus !== "pending" || this.closed) {
          clearTimeout(timer);
          resolve();
        } else this.waiters.push(check);
      };
      this.waiters.push(check);
    });
  }

  private sendOutput(callId: string, result: unknown) {
    if (!callId) return;
    this.deps.send({
      type: "conversation.item.create",
      item: { type: "function_call_output", call_id: callId, output: JSON.stringify(result) },
    });
  }
}

interface ResponseDone {
  id?: string;
  status?: string;
  status_details?: { reason?: string };
  output?: Array<{ type?: string } & Record<string, unknown>>;
}

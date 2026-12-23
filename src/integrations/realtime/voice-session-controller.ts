import type { Executor } from "../../core/harness/executor";
import type { ConfirmationEvidence, UtteranceTurn } from "../../core/harness/confirmation-evidence";
import type { TokenLogprob, TranscriptQuality } from "../../core/transcript/quality";
import { ADDRESSED, evaluateCandidateTurn, soundsAddressed } from "../../core/transcript/turn-gate";
import { ERROR_MESSAGES } from "../../core/harness/errors";
import type { TurnContext } from "../../core/harness/operations";
import { VoiceTurnTracker, type ResponseRecord } from "../../core/harness/voice-turn-tracker";
import { randomUUID } from "node:crypto";
import type { ApplicationStateRepository } from "../../core/state/repository";
import type { TrustedScope } from "../../core/state/types";
import { compareSession, type ProviderSession, type ReasoningEffort } from "../../config/realtime-models";
import type { Selection, WholeReason } from "../../core/voice/selection";
import type { ConversationBackend, ResponseKind } from "./conversation-backend";
import type { TranscriptSink } from "./transcript-file";
import { FirstNameBackend } from "./first-name-backend";
import type { VoiceTelemetry } from "../../observability/types";
import { providerUsage } from "../../observability/usage";

// The first-name test's own texts and limits live with its backend.
export { CLARIFY_NOTE, NAME_ATTEMPTS_BEFORE_TYPED_OFFER, RESUME_NOTE } from "./first-name-backend";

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
  /** For provider_session. */
  model?: string;
  effort?: string;
  durationMs?: number;
  version?: number;
  /** Which question or record, never its content. */
  fieldId?: string;
  recordId?: string;
  /** For response_done: output item types and content kinds (metadata only, no content). */
  items?: string;
  /** Confirmation, revision and structured answers: see ConversationEvent. Metadata only. */
  attempt?: number;
  candidates?: string;
  turns?: string;
  retry?: number;
  readBack?: string;
  origin?: string;
  parts?: string;
  asked?: string;
  accepted?: string;
  corrected?: string;
  unclear?: string;
  saved?: number;
  count?: number;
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
  /** It began while the assistant was speaking. */
  overlappedAssistant: boolean;
  responseId: string | null;
  itemState: "in_context" | "delete_requested" | "deleted" | "delete_failed" | "replaced_by_text";
  /** Text input mode: replacement progress (delete ack -> create ack). */
  textReplace: "none" | "deleting" | "creating" | "ready" | "failed";
  /** The response forced propose_answers (a name statement was detected). */
  forcedPropose: boolean;
}

type ServerEvent = { type: string; [k: string]: unknown };
type FunctionCallItem = { type: "function_call"; id?: string; name: string; arguments: string; call_id?: string; status?: string };
/** An item of the provider's conversation. `order`: where it stands in it. */
interface KnownItem { id: string; order: number; kind: "user_audio" | "user_text" | "assistant" | "tool_call" | "tool_result" }
interface Candidate {
  seq: number;
  order: number;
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
  overlappedAssistant: boolean;
  /** A response was requested for this turn, or a newer turn superseded it. */
  handled: boolean;
  responseId: string | null;
  itemState: InputTurnDiagnostics["itemState"];
  timer: ReturnType<typeof setTimeout> | null;
  textReplace: InputTurnDiagnostics["textReplace"];
  textItemId: string | null;
  replaceTimer: ReturnType<typeof setTimeout> | null;
  forcedPropose: boolean;
  /** The reply already waited once for the rest of this turn's answer. */
  held: boolean;
}

/** After this many selections the provider did not accept, the rest of the call uses the whole conversation. */
const MAX_REFUSED_SELECTIONS = 2;
const MAX_TIMELINE = 3000;
const MAX_CANDIDATES = 20;
const MAX_ORPHANS = 10;
const MAX_ARCHIVED_TURNS = 400;
/** Noise that cut the assistant off: how often in a row it says its question again by itself. */
const MAX_RESUMES = 3;
/** Unclear turns in a row that are answered. The last of these replies offers the screen; after it the assistant waits. */
export const MAX_CLARIFICATIONS = 3;
/** After a change on screen made the current question obsolete: wait until the edits stop before asking the next one. */
const EDITS_SETTLE_MS = 1500;
/** The user stopped in the middle of a phone number or email address: how long the reply waits for the rest, and how often in a row. */
const HOLD_MS = 1500;
const MAX_HOLDS = 3;
/** Max wait for each provider acknowledgement while replacing audio with text. */
const REPLACE_ACK_TIMEOUT_MS = 3000;
export interface ControllerDeps {
  /** What the session was created with: the effort goes with every reply too, and both are compared with the provider's report. */
  requested?: { model: string; reasoningEffort?: ReasoningEffort | undefined };
  /** What the conversation is about. Without it: the isolated first-name test, built from the three below. */
  backend?: ConversationBackend;
  scope?: TrustedScope;
  repo?: ApplicationStateRepository;
  execute?: Executor;
  /** Returns false if the event could not be sent (sideband not open). */
  send: (event: Record<string, unknown>) => unknown;
  clock: () => number; // ms since session creation
  /** Observability only (docs/OBSERVABILITY.md). Never throws and never changes anything. */
  telemetry?: VoiceTelemetry;
  /** Max wait for a user transcript (gate decision, or evidence in "off" mode). */
  transcriptWaitMs?: number;
  /** "guarded" (default): server input gate. "off": VAD auto-responds (TASK-002.1). */
  gate?: "guarded" | "off";
  /** EXPERIMENTAL limits for answering unclear speech again (turn-gate.ts, ADDRESSED); defaults there. */
  unclear?: { addressedMaxWords?: number; addressedMaxMs?: number };
  /** Guarded only: replace an accepted audio item with its transcript text. */
  inputMode?: "audio" | "text";
  /**
   * "controlled": the page holds sounds back while the assistant speaks (public/speech-gate.js), so
   * what arrives here is speech that lasted. "provider": every sound arrives and stops the assistant.
   */
  interruption?: "provider" | "controlled";
  /** How long a reply waits for the rest of a phone number or email address (HOLD_MS). Tests make it short. */
  holdMs?: number;
  /** SYNTHETIC DEMO ONLY: a local transcript file of the call (transcript-file.ts). Unset everywhere else. */
  transcript?: TranscriptSink;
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
  private speechBegan = false;
  private speechStartAudioMs: number | null = null;
  private speechEndAudioMs: number | null = null;
  private assistantInterrupted = false;
  private clarifyStreak = 0;
  /** Replies held back in a row for the rest of an answer (HOLD_MS), and the timer. */
  private holds = 0;
  private holdTimer: ReturnType<typeof setTimeout> | null = null;
  /** What the unclear turns were about: the limit counts per question, person and change being asked about. */
  private clarifyScope: string | null = null;
  private resumes = 0;
  private playing = false;
  private speechOverlaps = false;
  private editTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly archived: InputTurnDiagnostics[] = [];
  private readonly maxResumes: number;
  private greetingRequested = false;
  private responseActive = false;
  private responsePending: { kind: ResponseKind; candidate: Candidate | null; eventId: string; /** The same reply without a selection, in case that is refused. */ whole?: Record<string, unknown> | undefined } | null = null;
  private pendingContinuation: string | null = null;
  private readonly backend: ConversationBackend;
  /** The user typed a value on screen; the model should read it back. */
  private uiFollowUp = false;
  /** Say the current question (again). Any reply requested in the meantime takes care of it, so there is never one too many. */
  private retryReply = false;
  private eventCounter = 0;
  /** Provider-reported effective input config (from session.created/updated). */
  providerAudio: Record<string, unknown> | null = null;
  /** Model and effort as the provider reports them, compared with what was asked for. Null: nothing was reported yet. */
  providerSession: ProviderSession | null = null;

  constructor(private readonly deps: ControllerDeps) {
    if (!deps.backend && !(deps.scope && deps.repo && deps.execute)) throw new Error("VoiceSessionController needs a backend");
    this.backend = deps.backend ?? new FirstNameBackend({ scope: deps.scope!, repo: deps.repo!, execute: deps.execute! });
    this.gate = deps.gate ?? "off";
    this.maxResumes = deps.interruption === "controlled" ? MAX_RESUMES : 1;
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
    // Known at once, even while an earlier event is still being processed.
    if (event.type === "input_audio_buffer.speech_started") this.speechBegan = true;
    if (event.type === "input_audio_buffer.committed") this.speechBegan = false;
    this.queue = this.queue.then(() => this.process(event)).catch(() => {
      this.record({ kind: "controller_error", code: "INTERNAL_ERROR" });
    });
    return this.queue;
  }

  record(entry: Omit<TimelineEntry, "seq" | "atMs">): void {
    this.timeline.push({ seq: ++this.seq, atMs: Math.round(this.deps.clock()), ...entry });
    if (this.timeline.length > MAX_TIMELINE) this.timeline.splice(0, this.timeline.length - MAX_TIMELINE);
    this.deps.telemetry?.event(entry);
    this.deps.transcript?.event(entry);
  }

  // -------------------------------------------------------------------------
  // Bounded context (core/voice/selection.ts)

  private itemOrder = 0;
  private replyOrder = 0;
  private lastSpoken: KnownItem | null = null;
  /** Tool calls since the last user turn that got a reply. Null: the provider gave no ID, or the result was not sent. */
  private turnCalls: { call: KnownItem | null; output: KnownItem | null }[] = [];
  /** Selections the provider did not accept. */
  private refusedSelections = 0;
  private readonly selectedReplies = new Set<string>();

  /** The items for `response.input`, or why the reply gets the whole conversation. */
  private resolve(s: Selection): { items: KnownItem[] } | { whole: WholeReason } {
    if (this.refusedSelections >= MAX_REFUSED_SELECTIONS) return { whole: "switched_off" };
    if ("whole" in s) return s;
    const items: KnownItem[] = [];
    for (const seq of s.turns) {
      const c = [...this.candidates.values()].find((x) => x.seq === seq);
      if (!c) return { whole: "turn_unavailable" };
      if (c.itemState === "in_context") items.push({ id: c.itemId, order: c.order, kind: "user_audio" });
      else if (c.itemState === "replaced_by_text" && c.textItemId) items.push({ id: c.textItemId, order: c.order, kind: "user_text" });
      // Otherwise it was removed on purpose. The whole conversation must not bring it back either.
    }
    if (s.toolResults) {
      for (const { call, output } of this.turnCalls) {
        if (!call || !output) return { whole: "tool_item_unavailable" };
        items.push(call, output);
      }
    }
    if (s.lastReply && this.lastSpoken) items.push(this.lastSpoken);
    return { items: items.sort((a, b) => a.order - b.order) };
  }
  private recordSelection(r: { items: KnownItem[] } | { whole: WholeReason }) {
    this.record({ kind: "context_selected", ...("whole" in r ? { status: "whole", reason: r.whole } : { status: "selected", count: r.items.length, ...(r.items.length ? { items: r.items.map((i) => i.kind).join("+") } : {}) }) });
  }
  /** The provider did not accept the selection: the same reply once more, with the whole conversation. */
  private sendWhole(p: { kind: ResponseKind; candidate: Candidate | null; whole?: Record<string, unknown> | undefined }) {
    this.refusedSelections++;
    if (this.closed || !p.whole) return;
    if (this.speechBegan) {
      this.retryReply = true;
      this.record({ kind: "response_withheld", code: "USER_SPEAKING" });
      return;
    }
    const eventId = `gate_resp_${++this.eventCounter}`;
    if (this.deps.send({ type: "response.create", event_id: eventId, response: p.whole }) === false) {
      this.record({ kind: "response_request_dropped", code: p.kind });
      return;
    }
    this.responsePending = { kind: p.kind, candidate: p.candidate, eventId };
    this.recordSelection({ whole: "provider_rejected" });
  }

  /** Opening turn (AI disclosure + first question): requested once per session. */
  requestGreeting(): void {
    if (this.greetingRequested || this.closed) return;
    this.greetingRequested = true;
    this.record({ kind: "greeting_requested" });
    void this.requestResponse("greeting", null);
  }

  /** After on-screen input: one response so the model reads the value back. */
  requestUiFollowUp(o: { interrupt?: boolean } = {}): void {
    if (this.closed) return;
    if (o.interrupt) {
      this.stopAssistant("repeat_requested");
    }
    if (!this.guarded) {
      if (this.deps.send({ type: "response.create" }) !== false) this.record({ kind: "response_requested", reason: "ui_follow_up" });
      return;
    }
    if (o.interrupt) this.retryReply = true;
    else this.uiFollowUp = true;
    void this.handle({ type: "gate.flush" });
  }

  /** The page saved something. The backend decides whether that concerns the conversation at all. */
  async applicationChanged(): Promise<void> {
    if (this.closed) return;
    const effect = (await this.backend.onApplicationChanged?.()) ?? "obsolete";
    this.record({ kind: "application_change_notice", status: effect });
    if (effect !== "obsolete" || this.closed) {
      // Another edit while waiting: wait again, then speak once.
      if (effect === "quiet" && this.editTimer) this.afterEdits();
      return;
    }
    this.stopAssistant("application_changed");
    this.afterEdits();
  }
  private afterEdits() {
    if (this.editTimer) clearTimeout(this.editTimer);
    this.editTimer = setTimeout(() => {
      this.editTimer = null;
      this.retryReply = true;
      void this.handle({ type: "gate.flush" });
    }, EDITS_SETTLE_MS);
    this.editTimer.unref?.();
  }

  /** The user holds the talk button: they want to speak now. */
  /**
   * "barge_in": the page's speech filter decided that the user talks over the assistant. The page has
   * already muted it; this stops the reply at the provider too, so that the interrupted read-back or
   * question is recorded as not delivered (no yes can confirm it).
   */
  interruptNow(source: "push_to_talk" | "barge_in" = "push_to_talk"): void {
    if (!this.closed && (this.playing || this.responseActive)) this.stopAssistant(source);
  }
  private stopAssistant(source: "application_changed" | "push_to_talk" | "repeat_requested" | "barge_in") {
    if (!this.playing && !this.responseActive) return;
    if (this.responseActive) this.deps.send({ type: "response.cancel" });
    this.deps.send({ type: "output_audio_buffer.clear" });
    this.record({ kind: "interruption", reason: source });
  }

  /** Session ended: no further sends, no pending timers. */
  close(): void {
    this.closed = true;
    if (this.editTimer) clearTimeout(this.editTimer);
    if (this.holdTimer) clearTimeout(this.holdTimer);
    for (const c of this.candidates.values()) {
      if (c.timer) clearTimeout(c.timer);
      if (c.replaceTimer) clearTimeout(c.replaceTimer);
    }
    this.wakeAll();
  }

  inputTurns(o: { all?: boolean } = {}): InputTurnDiagnostics[] {
    return [...(o.all ? this.archived : []), ...[...this.candidates.values()].map((c) => this.describe(c))];
  }
  private describe(c: Candidate): InputTurnDiagnostics {
    return {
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
      overlappedAssistant: c.overlappedAssistant,
      responseId: c.responseId,
      itemState: c.itemState,
      textReplace: c.textReplace,
      forcedPropose: c.forcedPropose,
    };
  }

  private async process(event: ServerEvent): Promise<void> {
    const str = (k: string) => (typeof event[k] === "string" ? (event[k] as string) : undefined);
    const num = (k: string) => (typeof event[k] === "number" ? (event[k] as number) : null);
    const usage = this.deps.telemetry ? providerUsage(event) : null;
    if (usage) this.deps.telemetry?.usage(usage);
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
        if (this.deps.requested) {
          const now = compareSession(this.deps.requested, event.session), before = this.providerSession;
          this.providerSession = now;
          if (now.model !== before?.model || now.reasoningEffort !== before?.reasoningEffort || before === null) this.record({ kind: "provider_session", status: now.modelAgreement, code: now.effortAgreement, model: now.model ?? "not_reported", effort: now.reasoningEffort ?? "not_reported" });
        }
        return;
      }
      case "input_audio_buffer.speech_started":
        this.tracker.onSpeechStarted();
        this.speechActive = true;
        this.speechStartAudioMs = num("audio_start_ms");
        this.speechEndAudioMs = null;
        this.speechOverlaps = this.playing;
        this.record({ kind: "user_speech_started", ...(this.playing ? { status: "assistant_speaking" } : {}) });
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
        const record = this.tracker.onResponseCreated(response.id, await this.backend.version());
        this.backend.onResponseStarted?.(response.id, record.basisUserTurnSeq);
        this.responseActive = true;
        this.replyOrder = ++this.itemOrder;
        const pending = this.responsePending;
        this.responsePending = null;
        if (pending?.candidate) pending.candidate.responseId = response.id;
        if (pending?.whole) this.selectedReplies.add(response.id);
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
        this.playing = true;
        const since = this.lastSpeechStoppedAt === null ? undefined : Math.round(this.deps.clock() - this.lastSpeechStoppedAt);
        this.record({ kind: "model_audio_started", responseId, ...(since !== undefined ? { sinceSpeechStoppedMs: since } : {}) });
        return;
      }
      case "output_audio_buffer.stopped":
        await this.onBufferEnded(str("response_id"), "delivered");
        return;
      case "output_audio_buffer.cleared":
        if (this.speechActive) {
          this.assistantInterrupted = true;
          // Over WebRTC the provider does this at the first detected sound, also with interrupt_response: false (TASK-003D.2).
          if (this.playing) this.record({ kind: "interruption", reason: "speech_detected" });
        }
        await this.onBufferEnded(str("response_id"), "interrupted");
        return;
      case "conversation.item.truncated":
        this.record({ kind: "assistant_audio_truncated" });
        return;
      case "error": {
        const err = event.error as { type?: string; code?: string | null; event_id?: string | null } | undefined;
        const code = String(err?.code ?? err?.type ?? "unknown").slice(0, 64);
        const eventId = typeof err?.event_id === "string" ? err.event_id : "";
        const refused = eventId && this.responsePending?.eventId === eventId ? this.responsePending : null;
        if (refused) this.responsePending = null;
        const failedDelete = eventId.startsWith("gate_del_") ? [...this.candidates.values()].find((c) => eventId === `gate_del_${c.itemId}`) : undefined;
        if (failedDelete) failedDelete.itemState = "delete_failed";
        const failedCreate = eventId.startsWith("gate_txt_") ? [...this.candidates.values()].find((c) => eventId === `gate_txt_${c.itemId}`) : undefined;
        if (failedDelete?.textReplace === "deleting") await this.failReplace(failedDelete, "delete_failed");
        if (failedCreate?.textReplace === "creating") await this.failReplace(failedCreate, "create_failed");
        // No immediate retry (a refused response.create could loop); the next
        // response.done or gate decision flushes again.
        this.record({ kind: "provider_error", code, ...(eventId ? { reason: eventId.replace(/_[A-Za-z0-9-]+$/, "") } : {}) });
        // Not when the problem is something else that sending more would not solve.
        if (refused?.whole && !/active_response|rate_limit|quota|expired/.test(code)) this.sendWhole(refused);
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
      order: ++this.itemOrder,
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
      overlappedAssistant: this.speechOverlaps,
      handled: false,
      responseId: null,
      itemState: "in_context",
      timer: null,
      textReplace: "none",
      textItemId: null,
      replaceTimer: null,
      forcedPropose: false,
      held: false,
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
    const spelling = this.backend.expectsSpelling?.() ?? false;
    const result = evaluateCandidateTurn({
      status: c.transcriptStatus === "pending" ? "timeout" : c.transcriptStatus,
      transcript: c.transcript,
      logprobs: c.logprobs,
      speechMs: c.speechMs,
    }, { spelling });
    c.quality = result.quality;
    let decision: Candidate["decision"] = result.decision === "accept" ? "accepted" : result.decision === "reject" ? "rejected" : "clarify";
    let reason = result.reason;
    // Asked again for unclear speech that sounds meant for the assistant, up to a limit; the last time the screen is offered.
    // Longer unclear speech in a row is taken for the room, not the user. Never more without an accepted turn in between.
    const addressed = soundsAddressed({ status: c.transcriptStatus === "pending" ? "timeout" : c.transcriptStatus, transcript: c.transcript, logprobs: c.logprobs, speechMs: c.speechMs }, { maxWords: this.deps.unclear?.addressedMaxWords ?? ADDRESSED.maxWords, maxMs: this.deps.unclear?.addressedMaxMs ?? ADDRESSED.maxMs }, { spelling });
    // Another question, person or change than the unclear turns before: the count starts again. A change elsewhere on screen does not.
    if (decision === "clarify") {
      const scope = this.backend.recoveryScope?.() ?? null;
      if (scope !== this.clarifyScope) this.clarifyStreak = 0;
      this.clarifyScope = scope;
    }
    if (this.guarded && decision === "clarify" && this.clarifyStreak >= 1 && (this.clarifyStreak >= MAX_CLARIFICATIONS || !addressed)) {
      decision = "rejected";
      reason = `clarify_limit:${reason}`;
    }
    c.decision = decision;
    c.reason = reason;
    this.deps.transcript?.user(c.seq, c.transcript, decision, reason);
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
      this.resumes = 0;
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
      // Half a phone number or email address: wait a moment for the rest instead of talking over it.
      if (latest.decision === "accepted" && !latest.held && this.holds < MAX_HOLDS) {
        const incomplete = this.backend.waitsForMore?.(this.acceptedTurns(latest.seq)) ?? null;
        if (incomplete) {
          latest.held = true;
          this.holds++;
          this.record({ kind: "response_held", turnId: `turn_${latest.seq}`, reason: incomplete });
          if (this.holdTimer) clearTimeout(this.holdTimer);
          this.holdTimer = setTimeout(() => void this.handle({ type: "gate.flush" }), this.deps.holdMs ?? HOLD_MS);
          this.holdTimer.unref?.();
          return;
        }
      }
      this.holds = 0;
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
      if (all.some((c) => c.seq >= newestRejected.seq && c.interruptedAssistant) && this.resumes < this.maxResumes) {
        this.resumes++;
        this.pendingContinuation = null;
        await this.requestResponse("resume", newestRejected);
        return;
      }
    }
    if (this.uiFollowUp || this.retryReply) {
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
    this.retryReply = false;
    const eventId = `gate_resp_${++this.eventCounter}`;
    // Building the reply may take a moment (saving an answer): nothing else may be requested meanwhile.
    if (this.guarded) this.responsePending = { kind, candidate, eventId };
    const planned = this.backend.planResponse(kind, this.acceptedTurns(candidate?.seq ?? Number.MAX_SAFE_INTEGER), kind === "clarify" ? { attempt: this.clarifyStreak, last: this.clarifyStreak >= MAX_CLARIFICATIONS } : undefined);
    let plan: Awaited<typeof planned>;
    try {
      plan = planned instanceof Promise ? await planned : planned;
    } catch (e) {
      this.responsePending = null;
      throw e;
    }
    if (kind === "turn" || kind === "clarify") this.turnCalls = [];
    // The documentation gives a reply a default of its own and does not say whether the session's effort comes first. So it is sent with both.
    const effort = this.deps.requested?.reasoningEffort;
    if (effort && plan.response) plan = { ...plan, response: { ...plan.response, reasoning: { effort } } };
    const chosen = plan.select && plan.response && this.guarded ? this.resolve(plan.select) : null;
    const picked = chosen && "items" in chosen ? chosen.items : null;
    const response = picked ? { ...plan.response, input: picked.map((i) => ({ type: "item_reference", id: i.id })) } : plan.response;
    // To be sent instead if the provider does not accept the references.
    if (picked && picked.length > 0 && this.responsePending?.eventId === eventId) this.responsePending.whole = plan.response;
    if (candidate) candidate.forcedPropose = plan.forced;
    if (plan.forget && candidate) this.deleteItem(candidate);
    if (this.closed) return;
    if (this.guarded && this.speechBegan) {
      // The user started talking while the reply was being prepared: do not talk over them.
      // Their words, or the follow-up if it was only noise, get a fresh reply.
      this.responsePending = null;
      this.retryReply = true;
      this.record({ kind: "response_withheld", code: "USER_SPEAKING" });
      return;
    }
    const ok = this.deps.send({ type: "response.create", event_id: eventId, ...(response ? { response } : {}) });
    if (ok === false) {
      if (this.responsePending?.eventId === eventId) this.responsePending = null;
      this.record({ kind: "response_request_dropped", code: kind });
      return;
    }
    this.record({
      kind: "response_requested",
      reason: candidate?.forcedPropose && kind === "turn" ? "turn:forced_propose" : kind,
      ...(candidate ? { turnId: `turn_${candidate.seq}` } : {}),
      ...(forResponseId ? { responseId: forResponseId } : {}),
    });
    if (chosen) this.recordSelection(chosen);
  }

  /** Accepted, transcribed user turns up to `seq`, oldest first. */
  private acceptedTurns(seq: number): UtteranceTurn[] {
    return [...this.candidates.values()]
      .filter((c) => c.seq <= seq && c.decision === "accepted" && c.transcriptStatus === "completed" && c.transcript)
      .map((c) => ({ userTurnSeq: c.seq, status: "completed" as const, transcript: c.transcript, quality: c.quality, logprobs: c.logprobs }));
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
      this.archived.push(this.describe(c));
      if (this.archived.length > MAX_ARCHIVED_TURNS) this.archived.shift();
      this.candidates.delete(oldest);
    }
  }

  // ---------------------------------------------------------------------------
  // Responses, playback and tools

  /** Buffer-level playback resolution (see VoiceTurnTracker). */
  private async onBufferEnded(eventResponseId: string | undefined, outcome: "delivered" | "interrupted") {
    const records = outcome === "delivered" ? this.tracker.onBufferStopped() : this.tracker.onBufferCleared();
    this.record({ kind: outcome === "delivered" ? "model_audio_delivered" : "model_audio_interrupted", ...(eventResponseId ? { responseId: eventResponseId } : {}) });
    this.playing = false;
    const userTurnSeq = this.tracker.currentUserTurnSeq;
    for (const r of records) {
      if (await this.backend.onPlayback(r, outcome, userTurnSeq)) {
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
    this.deps.transcript?.assistant(transcript, status);
    const readBackProposalIds = await this.backend.readBackIds(response.id, transcript, hasAudio);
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
    const spoken = (response.output ?? []).find((i) => i.type === "message");
    if (spoken) this.lastSpoken = typeof spoken.id === "string" ? { id: spoken.id, order: this.replyOrder, kind: "assistant" } : null;
    // A reply that failed after it was accepted may be the selection's fault too: twice, and it is not used any more.
    if (this.selectedReplies.delete(response.id) && status === "failed") this.refusedSelections++;
    const again = this.backend.wantsAnotherReply?.({ responseId: response.id, status, hasAudio, toolCalls: calls.length > 0 }) ?? false;
    if (calls.length === 0) {
      if (again) {
        this.retryReply = true;
        this.record({ kind: "reply_incomplete", responseId: response.id, status });
      }
      await this.flush();
      return;
    }
    const responseId = response.id, order = this.replyOrder;
    this.toolQueue = this.toolQueue
      .then(() => this.runCalls(responseId, status, calls, order))
      .catch(() => this.record({ kind: "controller_error", code: "INTERNAL_ERROR" }));
  }

  private turnContextFor(responseId: string): TurnContext {
    const turn = this.tracker.turnContext(responseId);
    // Guarded: only a newer turn the gate did not reject supersedes this call,
    // so background noise cannot fence a legitimate call.
    return this.guarded && turn.userTurnSeq >= 0 ? { ...turn, stale: this.supersededGuarded(responseId) } : turn;
  }

  private async runCalls(responseId: string, status: ResponseRecord["status"], calls: FunctionCallItem[], order: number) {
    const response = { id: responseId };
    let anyApplied = false;
    if (this.guarded) await this.waitForDecisions(this.waitMs + 500);
    for (const call of calls) {
      const callId = call.call_id ?? "";
      const answered = (output: KnownItem | null) => { if (this.backend.selectsContext) this.turnCalls.push({ call: call.id ? { id: call.id, order: order + 0.5, kind: "tool_call" } : null, output }); };
      const completed = status === "completed" && (call.status === undefined || call.status === "completed");
      if (!completed) {
        // Fenced: the response was cancelled (e.g. user barged in). Not executed.
        answered(this.sendOutput(callId, { ok: false, tool: call.name, code: "RESPONSE_CANCELLED", message: ERROR_MESSAGES.RESPONSE_CANCELLED }));
        this.record({ kind: "tool_skipped", responseId: response.id, toolCallId: callId, toolName: call.name, code: "RESPONSE_CANCELLED" });
        await this.backend.onCancelledCall({ name: call.name, arguments: call.arguments, callId, responseId: response.id, turn: this.tracker.turnContext(response.id) });
        continue;
      }
      const evidence = await this.utteranceEvidence(response.id);
      const r = await this.backend.execute({
        name: call.name, arguments: call.arguments, callId, responseId: response.id,
        turn: this.turnContextFor(response.id), // computed after the wait: newer speech => stale
        turns: evidence.kind === "utterances" ? evidence.turns : [],
      });
      answered(this.sendOutput(callId, r.output));
      this.record({ kind: "tool_executed", responseId: response.id, toolCallId: callId, ...r.entry });
      if (r.entry.status === "rejected") this.deps.transcript?.refusedCall(call.name, call.arguments, r.entry.code);
      if (r.applied) anyApplied = true;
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

  /** Returns the item, if it can be referenced later. */
  private sendOutput(callId: string, result: unknown): KnownItem | null {
    if (!callId) return null;
    const id = this.backend.selectsContext ? `out_${++this.eventCounter}` : null;
    const ok = this.deps.send({
      type: "conversation.item.create",
      item: { ...(id ? { id } : {}), type: "function_call_output", call_id: callId, output: JSON.stringify(result) },
    });
    return id && ok !== false ? { id, order: ++this.itemOrder, kind: "tool_result" } : null;
  }
}

interface ResponseDone {
  id?: string;
  status?: string;
  status_details?: { reason?: string };
  output?: Array<{ type?: string } & Record<string, unknown>>;
}

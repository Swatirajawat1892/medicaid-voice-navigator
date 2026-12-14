import type { Executor } from "../../core/harness/executor";
import type { ConfirmationEvidence, UtteranceTurn } from "../../core/harness/confirmation-evidence";
import { applyPresentation } from "../../core/harness/presentation";
import { assessTranscript, type TranscriptQuality } from "../../core/transcript/quality";
import { transcriptMentionsValue } from "../../core/harness/readback";
import { ERROR_MESSAGES } from "../../core/harness/errors";
import { VoiceTurnTracker, type ResponseRecord } from "../../core/harness/voice-turn-tracker";
import { DEFAULT_GATE_POLICY, evaluateCandidate, type GateDecision, type GatePolicy, type VoiceMode } from "../../core/voice/input-gate";
import { randomUUID } from "node:crypto";
import type { ApplicationStateRepository } from "../../core/state/repository";
import type { TrustedScope } from "../../core/state/types";
import type { BargeInPolicy } from "./session-config";

/** Metadata-only timeline entry. Never contains audio, transcripts or values. */
export interface TimelineEntry {
  seq: number;
  /** ms since session creation, measured on the backend when the event was received. */
  atMs: number;
  kind: string;
  responseId?: string;
  turnId?: string;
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

/** Browser-safe view of one candidate user turn (no transcript text). */
export interface InputTurnView {
  turnId: string | null;
  itemId: string | null;
  speechIndex: number;
  state: "speaking" | "committed" | "accepted" | "rejected";
  reason: string | null;
  bargedIn: boolean;
  /** Browser-reported mic level (dBFS) of the segment, if any. */
  levelDb: number | null;
}

type ServerEvent = { type: string; [k: string]: unknown };
type FunctionCallItem = { type: "function_call"; name: string; arguments: string; call_id?: string; status?: string };

const MAX_TIMELINE = 300;
const MAX_USER_TURNS = 20;
const MAX_CANDIDATES = 40;
/** Proposal grounding looks at this many of the user's latest accepted turns. */
const GROUNDING_TURNS = 2;
/** A VAD segment that is never committed is dropped after this long. */
const NO_COMMIT_MS = 2500;
/**
 * Push-to-talk: a release this soon after the press (server receipt times,
 * including the browser's 250 ms tail) is a tap, not speech. Observed live: a
 * 60 ms tap committed ~375 ms of near-silence, which the transcriber turned
 * into words. Such buffers are cleared, never committed.
 */
const MIN_PTT_HOLD_MS = 450;
/** After the transcript, wait this long at most for the browser's level report. */
const LEVEL_WAIT_MS = 400;
/** Reference level = loudest of the user's last N accepted hands-free turns. */
const LEVEL_REFERENCE_TURNS = 5;

/** In-memory only, bounded; never logged, persisted or sent to the browser. */
interface UserTranscript {
  status: "pending" | "completed" | "failed";
  transcript: string | null;
  quality: TranscriptQuality | null;
}

/** A speech segment (VAD start, or push-to-talk press) awaiting the gate. */
interface Candidate {
  speechIndex: number;
  itemId: string | null;
  userTurnSeq: number | null;
  state: InputTurnView["state"];
  reason: string | null;
  /** The assistant was cut off when this segment started. */
  bargedIn: boolean;
  levelDb: number | null;
  decided: Promise<void>;
  resolveDecided: () => void;
}

type Owed = "turn" | "resume" | "continue";
const OWED_PRIORITY: Record<Owed, number> = { continue: 1, resume: 2, turn: 3 };

export interface ControllerOptions {
  scope: TrustedScope;
  repo: ApplicationStateRepository;
  execute: Executor;
  send: (event: Record<string, unknown>) => void;
  clock: () => number; // ms since session creation
  /** Max wait for the user's transcript before judging evidence or a turn. */
  transcriptWaitMs?: number;
  mode?: VoiceMode;
  /** Input acceptance gate (default on). Off = TASK-002.1 behaviour. */
  inputGate?: boolean;
  bargeIn?: BargeInPolicy;
  gatePolicy?: GatePolicy;
}

/**
 * Consumes Realtime server events (from the sideband) in order. Executes only
 * finalized function calls, at response.done, never argument deltas. Calls
 * from cancelled responses or superseded turns are not applied.
 *
 * With the input gate on (or in push-to-talk), VAD never starts or interrupts
 * a response: every finalized user audio item is a CANDIDATE. When its
 * transcript arrives the gate accepts it (one response.create) or rejects it
 * (no response; the item is deleted from the model's context with
 * conversation.item.delete).
 */
export class VoiceSessionController {
  readonly tracker = new VoiceTurnTracker();
  readonly timeline: TimelineEntry[] = [];
  private seq = 0;
  private queue: Promise<void> = Promise.resolve();
  /** Tool calls run on their own sequential queue so they can wait for transcripts and gate decisions. */
  private toolQueue: Promise<void> = Promise.resolve();
  /** Gate decisions run in commit order on their own queue. */
  private gateQueue: Promise<void> = Promise.resolve();
  private lastSpeechStoppedAt: number | null = null;
  private readonly turnItems = new Map<number, string>(); // userTurnSeq -> user item_id
  private readonly transcripts = new Map<string, UserTranscript>();
  private readonly transcriptWaiters = new Map<string, Array<() => void>>();
  private readonly candidates = new Map<number, Candidate>(); // speechIndex -> candidate
  private readonly itemCandidate = new Map<string, number>();
  private assistantAudioActive = false;
  private owed: Owed | null = null;
  private consecutiveRejections = 0;
  private pttOpen: number | null = null;
  private pttStartedAt = 0;
  /** Mic levels reported by the browser, by item ID (may arrive before the commit). */
  private readonly levels = new Map<string, number>();
  private readonly levelWaiters = new Map<string, () => void>();
  readonly mode: VoiceMode;
  readonly gate: boolean;
  readonly bargeInPolicy: BargeInPolicy;

  constructor(private readonly deps: ControllerOptions) {
    this.mode = deps.mode ?? "hands_free";
    this.gate = deps.inputGate !== false;
    this.bargeInPolicy = deps.bargeIn ?? "immediate";
  }

  /** The server decides responses: always with the gate, and always in push-to-talk. */
  get controlled(): boolean {
    return this.gate || this.mode === "push_to_talk";
  }

  /** Resolves when all queued events, gate decisions and tool calls have been processed. */
  async idle(): Promise<void> {
    let before: Promise<void>[];
    do {
      before = [this.queue, this.toolQueue, this.gateQueue];
      await Promise.all(before);
    } while (before[0] !== this.queue || before[1] !== this.toolQueue || before[2] !== this.gateQueue);
  }

  /** Enqueue an event; processing is strictly sequential. */
  handle(event: ServerEvent): Promise<void> {
    return this.enqueue(() => this.process(event));
  }

  private enqueue(fn: () => Promise<void>): Promise<void> {
    this.queue = this.queue.then(fn).catch(() => this.record({ kind: "controller_error", code: "INTERNAL_ERROR" }));
    return this.queue;
  }

  record(entry: Omit<TimelineEntry, "seq" | "atMs">): void {
    this.timeline.push({ seq: ++this.seq, atMs: Math.round(this.deps.clock()), ...entry });
    if (this.timeline.length > MAX_TIMELINE) this.timeline.splice(0, this.timeline.length - MAX_TIMELINE);
  }

  inputTurns(limit = 20): InputTurnView[] {
    return [...this.candidates.values()].slice(-limit).map((c) => ({
      turnId: c.userTurnSeq === null ? null : `turn_${c.userTurnSeq}`,
      itemId: c.itemId,
      speechIndex: c.speechIndex,
      state: c.state,
      reason: c.reason,
      bargedIn: c.bargedIn,
      levelDb: c.levelDb,
    }));
  }

  /** Browser-measured mic level for a VAD segment (hands-free distance heuristic). */
  onInputLevel(itemId: string, levelDb: number): void {
    this.levels.set(itemId, levelDb);
    if (this.levels.size > 64) this.levels.delete(this.levels.keys().next().value as string);
    const c = this.candidateOf(itemId);
    if (c) c.levelDb = levelDb;
    this.levelWaiters.get(itemId)?.();
  }

  private waitForLevel(itemId: string, ms: number): Promise<void> {
    if (this.levels.has(itemId)) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.levelWaiters.delete(itemId);
        resolve();
      }, ms);
      this.levelWaiters.set(itemId, () => {
        clearTimeout(timer);
        this.levelWaiters.delete(itemId);
        resolve();
      });
    });
  }

  /** Loudest level among the user's recent accepted hands-free turns. */
  private referenceLevel(): number | null {
    const recent = [...this.candidates.values()]
      .filter((c) => c.state === "accepted" && c.levelDb !== null)
      .slice(-LEVEL_REFERENCE_TURNS)
      .map((c) => c.levelDb!);
    return recent.length ? Math.max(...recent) : null;
  }

  get rejectedInARow(): number {
    return this.consecutiveRejections;
  }

  // ---------- push-to-talk (driven by deliberate user interaction) ----------

  /** Press: cut off the assistant (deliberate barge-in) and start a fresh input buffer. */
  pttStart(): Promise<void> {
    return this.enqueue(async () => {
      if (this.mode !== "push_to_talk") return;
      if (this.pttOpen !== null) this.reject(this.candidates.get(this.pttOpen), "superseded_press");
      const c = this.newCandidate(null);
      this.pttOpen = c.speechIndex;
      this.pttStartedAt = this.deps.clock();
      this.bargeIn(c, "ptt_press");
      this.deps.send({ type: "input_audio_buffer.clear" });
      this.record({ kind: "ptt_start" });
    });
  }

  /** Release: commit what was captured; the gate then decides on the transcript. */
  pttStop(): Promise<void> {
    return this.enqueue(async () => {
      if (this.mode !== "push_to_talk" || this.pttOpen === null) return;
      const heldMs = Math.round(this.deps.clock() - this.pttStartedAt);
      if (heldMs < MIN_PTT_HOLD_MS) {
        this.deps.send({ type: "input_audio_buffer.clear" });
        this.record({ kind: "ptt_stop", reason: "tap", durationMs: heldMs });
        this.reject(this.candidates.get(this.pttOpen), "too_short");
        this.pttOpen = null;
        return;
      }
      this.deps.send({ type: "input_audio_buffer.commit" });
      this.record({ kind: "ptt_stop", durationMs: heldMs });
    });
  }

  // ---------- event processing ----------

  private async process(event: ServerEvent): Promise<void> {
    const str = (k: string) => (typeof event[k] === "string" ? (event[k] as string) : undefined);
    switch (event.type) {
      case "session.created":
      case "session.updated":
        this.record({ kind: event.type });
        return;
      case "input_audio_buffer.speech_started": {
        const c = this.newCandidate(str("item_id") ?? null);
        this.record({ kind: "user_speech_started" });
        if (this.gate && this.bargeInPolicy === "immediate") this.bargeIn(c, "speech_started");
        return;
      }
      case "input_audio_buffer.speech_stopped": {
        this.lastSpeechStoppedAt = this.deps.clock();
        this.record({ kind: "user_speech_stopped" });
        const c = this.findSpeaking(str("item_id"));
        if (c && this.controlled) {
          const timer = setTimeout(() => {
            void this.enqueue(async () => {
              if (c.state === "speaking") this.reject(c, "no_commit");
            });
          }, NO_COMMIT_MS);
          timer.unref?.();
        }
        return;
      }
      case "input_audio_buffer.committed": {
        const seq = this.tracker.onUserTurnCommitted();
        const itemId = str("item_id");
        const c = this.findSpeaking(itemId) ?? this.newCandidate(itemId ?? null); // defensive: commit without a start
        c.state = "committed";
        c.userTurnSeq = seq;
        if (this.pttOpen === c.speechIndex) this.pttOpen = null;
        if (itemId) {
          c.itemId = itemId;
          this.itemCandidate.set(itemId, c.speechIndex);
          this.turnItems.set(seq, itemId);
          if (!this.transcripts.has(itemId)) this.transcripts.set(itemId, { status: "pending", transcript: null, quality: null });
          this.trimUserTurns();
        }
        this.record({ kind: "user_turn_committed", turnId: `turn_${seq}` });
        if (this.controlled) {
          this.gateQueue = this.gateQueue.then(() => this.decide(c)).catch(() => this.record({ kind: "controller_error", code: "GATE_ERROR" }));
        }
        return;
      }
      case "conversation.item.input_audio_transcription.completed": {
        const itemId = str("item_id");
        if (!itemId) return;
        const transcript = str("transcript") ?? "";
        const quality = assessTranscript(transcript, event.logprobs as { logprob: number }[] | null | undefined);
        this.transcripts.set(itemId, { status: "completed", transcript, quality });
        this.wake(itemId);
        // Metadata only: quality flags, never the text.
        this.record({ kind: "user_transcript", ...(quality.uncertain ? { code: quality.reasons.join(",").slice(0, 64) } : {}) });
        return;
      }
      case "conversation.item.input_audio_transcription.failed": {
        const itemId = str("item_id");
        if (!itemId) return;
        this.transcripts.set(itemId, { status: "failed", transcript: null, quality: null });
        this.wake(itemId);
        this.record({ kind: "user_transcript_failed" });
        return;
      }
      case "conversation.item.deleted":
        this.record({ kind: "user_item_deleted" });
        return;
      case "response.created": {
        const response = event.response as { id?: string } | undefined;
        if (!response?.id) return;
        const state = await this.deps.repo.getState(this.deps.scope.sessionId);
        const record = this.tracker.onResponseCreated(response.id, state?.version ?? 0);
        this.record({ kind: "response_created", responseId: response.id, turnId: `turn_${record.basisUserTurnSeq}`, version: record.versionAtStart });
        return;
      }
      case "response.done":
        await this.onResponseDone(event.response as ResponseDone | undefined);
        this.maybeRespond(); // a deferred response may now be created
        return;
      case "output_audio_buffer.started": {
        const responseId = str("response_id");
        this.assistantAudioActive = true;
        if (!responseId) return;
        this.tracker.onPlaybackStarted(responseId);
        const since = this.lastSpeechStoppedAt === null ? undefined : Math.round(this.deps.clock() - this.lastSpeechStoppedAt);
        this.record({ kind: "model_audio_started", responseId, ...(since !== undefined ? { sinceSpeechStoppedMs: since } : {}) });
        return;
      }
      case "output_audio_buffer.stopped":
        this.assistantAudioActive = false;
        await this.onBufferEnded(str("response_id"), "delivered");
        return;
      case "output_audio_buffer.cleared":
        this.assistantAudioActive = false;
        await this.onBufferEnded(str("response_id"), "interrupted");
        return;
      case "conversation.item.truncated":
        this.record({ kind: "assistant_audio_truncated" });
        return;
      case "error": {
        const err = event.error as { type?: string; code?: string | null } | undefined;
        const code = String(err?.code ?? err?.type ?? "unknown").slice(0, 64);
        this.record({ kind: "provider_error", code });
        // Push-to-talk released with (almost) no audio: nothing to judge.
        if (code === "input_audio_buffer_commit_empty" && this.pttOpen !== null) {
          this.reject(this.candidates.get(this.pttOpen), "too_short");
          this.pttOpen = null;
        }
        return;
      }
      default:
        return; // deltas, transcripts, rate limits: not needed server-side
    }
  }

  // ---------- input gate ----------

  private findSpeaking(itemId: string | undefined): Candidate | undefined {
    const byItem = itemId ? this.candidateOf(itemId) : undefined;
    if (byItem?.state === "speaking") return byItem;
    return [...this.candidates.values()].find((x) => x.state === "speaking");
  }

  private newCandidate(itemId: string | null): Candidate {
    const speechIndex = this.tracker.onSpeechStarted();
    let resolveDecided!: () => void;
    const decided = new Promise<void>((r) => (resolveDecided = r));
    const c: Candidate = {
      speechIndex, itemId, userTurnSeq: null, state: "speaking", reason: null, bargedIn: false,
      levelDb: itemId ? (this.levels.get(itemId) ?? null) : null, decided, resolveDecided,
    };
    this.candidates.set(speechIndex, c);
    if (itemId) this.itemCandidate.set(itemId, speechIndex);
    if (this.candidates.size > MAX_CANDIDATES) {
      const oldest = this.candidates.values().next().value as Candidate;
      oldest.resolveDecided();
      this.candidates.delete(oldest.speechIndex);
      if (oldest.itemId) this.itemCandidate.delete(oldest.itemId);
    }
    if (!this.controlled) c.resolveDecided(); // legacy mode: never decided, always supersedes
    return c;
  }

  /** Cut the assistant off (cancel generation, discard unplayed audio). */
  private bargeIn(c: Candidate, why: string): void {
    const active = this.tracker.activeResponse();
    if (!active && !this.assistantAudioActive) return;
    if (active) this.deps.send({ type: "response.cancel", response_id: active.responseId });
    // WebRTC only: discards unplayed output audio (preceded by response.cancel per the API reference).
    if (this.assistantAudioActive) this.deps.send({ type: "output_audio_buffer.clear" });
    c.bargedIn = true;
    this.record({ kind: "barge_in", reason: why, ...(active ? { responseId: active.responseId } : {}) });
  }

  private async decide(c: Candidate): Promise<void> {
    if (c.state !== "committed" || !c.itemId) return;
    await this.waitForTranscript(c.itemId, this.deps.transcriptWaitMs ?? 3000);
    if (c.state !== "committed") return; // decided elsewhere
    const policy = this.deps.gatePolicy ?? DEFAULT_GATE_POLICY;
    if (this.mode === "hands_free" && policy.maxLevelDropDb > 0) await this.waitForLevel(c.itemId, LEVEL_WAIT_MS);
    if (c.state !== "committed") return;
    c.levelDb = this.levels.get(c.itemId) ?? c.levelDb;
    const t = this.transcripts.get(c.itemId);
    const decision: GateDecision = evaluateCandidate(
      {
        status: t?.status === "completed" ? "completed" : t?.status === "failed" ? "failed" : "missing",
        transcript: t?.transcript ?? null,
        quality: t?.quality ?? null,
        levelDb: c.levelDb,
        referenceDb: this.referenceLevel(),
      },
      this.mode,
      policy,
    );
    if (decision.verdict === "reject") {
      this.reject(c, decision.reason);
      return;
    }
    c.state = "accepted";
    c.reason = decision.reason;
    c.resolveDecided();
    this.consecutiveRejections = 0;
    this.record({ kind: "turn_accepted", turnId: `turn_${c.userTurnSeq}`, reason: decision.reason });
    if (this.bargeInPolicy === "after_accept" && !c.bargedIn) this.bargeIn(c, "turn_accepted");
    this.owe("turn");
    this.maybeRespond();
  }

  private reject(c: Candidate | undefined, reason: string): void {
    if (!c || c.state === "accepted" || c.state === "rejected") return;
    const committed = c.state === "committed";
    c.state = "rejected";
    c.reason = reason;
    this.tracker.onSpeechRejected(c.speechIndex);
    c.resolveDecided();
    this.consecutiveRejections += 1;
    // Remove the audio item from the model's context (verified live: a deleted
    // item is not visible to later responses).
    if (committed && c.itemId) this.deps.send({ type: "conversation.item.delete", item_id: c.itemId });
    this.record({ kind: "turn_rejected", ...(c.userTurnSeq !== null ? { turnId: `turn_${c.userTurnSeq}` } : {}), reason });
    // Noise cut the assistant off: let it repeat its point.
    if (c.bargedIn) this.owe("resume");
    this.maybeRespond();
  }

  private owe(kind: Owed): void {
    if (!this.owed || OWED_PRIORITY[kind] > OWED_PRIORITY[this.owed]) this.owed = kind;
  }

  /**
   * The only place (besides the greeting) that creates responses in
   * controlled mode. Creates at most one, and only when no speech segment is
   * still undecided and no response is generating.
   */
  private maybeRespond(): void {
    if (!this.controlled || !this.owed) return;
    const undecided = [...this.candidates.values()].some((c) => c.state === "speaking" || c.state === "committed");
    if (undecided) return; // the newest words decide; this re-runs after each decision
    if (this.tracker.activeResponse()) return; // re-runs at response.done
    const kind = this.owed;
    this.owed = null;
    if (kind === "resume") {
      this.deps.send({
        type: "conversation.item.create",
        item: {
          type: "message",
          role: "system",
          content: [{ type: "input_text", text: "Background sound cut off your last reply; it was not the user speaking. Briefly repeat your last question." }],
        },
      });
    }
    this.deps.send({ type: "response.create" });
    this.record({ kind: "response_requested", reason: kind });
  }

  // ---------- playback ----------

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

  // ---------- tool calls ----------

  private async onResponseDone(response: ResponseDone | undefined) {
    if (!response?.id) return;
    const status = (response.status ?? "completed") as ResponseRecord["status"];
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
    if (calls.length === 0) return;
    const responseId = response.id;
    this.toolQueue = this.toolQueue
      .then(() => this.runCalls(responseId, status, calls))
      .catch(() => this.record({ kind: "controller_error", code: "INTERNAL_ERROR" }));
  }

  /**
   * Before judging staleness, wait (bounded) for the gate to decide speech
   * that started after the response began: rejected noise must not fence the
   * call, accepted speech must. Anything still undecided counts as newer speech.
   */
  private async settleNewerSpeech(responseId: string): Promise<void> {
    if (!this.controlled) return;
    const basis = this.tracker.getResponse(responseId)?.basisSpeechStarts ?? 0;
    const pending = this.tracker
      .supersedingSpeech(basis)
      .map((i) => this.candidates.get(i))
      .filter((c): c is Candidate => !!c && (c.state === "speaking" || c.state === "committed"));
    if (pending.length === 0) return;
    const limit = (this.deps.transcriptWaitMs ?? 3000) + 1500;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([Promise.all(pending.map((c) => c.decided)), new Promise((r) => (timer = setTimeout(r, limit)))]);
    clearTimeout(timer);
  }

  private async runCalls(responseId: string, status: ResponseRecord["status"], calls: FunctionCallItem[]) {
    const response = { id: responseId };
    let anyApplied = false;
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
      const evidence =
        call.name === "confirm_answers" || call.name === "propose_answers" ? await this.utteranceEvidence(response.id, call.name) : undefined;
      await this.settleNewerSpeech(response.id);
      const { result, event } = await this.deps.execute({
        scope: this.deps.scope,
        toolName: call.name,
        rawArguments: call.arguments,
        toolCallId: callId,
        turn: this.tracker.turnContext(response.id), // computed after the waits: newer accepted speech => stale
        ...(evidence ? { evidence } : {}),
      });
      this.sendOutput(callId, result);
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

    // Ask the model to continue (it must speak about the tool result) unless
    // the user has a newer turn; that turn then gets the reply.
    if (!anyApplied) return;
    if (this.controlled) {
      if (!this.tracker.isStale(response.id)) this.owe("continue");
      this.maybeRespond();
    } else if (!this.tracker.isStale(response.id)) {
      this.deps.send({ type: "response.create" });
      this.record({ kind: "response_requested", responseId: response.id });
    }
  }

  /**
   * Evidence = the user's own transcribed turns up to the turn this response
   * answers. With the gate on, only ACCEPTED turns count (rejected noise is
   * never evidence). Confirmation: all of them (the operation keeps those after
   * the read-back). Proposal: the latest accepted turns only.
   */
  private async utteranceEvidence(responseId: string, tool: "confirm_answers" | "propose_answers"): Promise<ConfirmationEvidence> {
    const basis = this.tracker.getResponse(responseId)?.basisUserTurnSeq ?? 0;
    const basisItem = this.turnItems.get(basis);
    if (basisItem) await this.waitForTranscript(basisItem, this.deps.transcriptWaitMs ?? 3000);
    let turns: UtteranceTurn[] = [...this.turnItems.entries()]
      .filter(([seq, itemId]) => seq <= basis && (!this.controlled || this.candidateOf(itemId)?.state === "accepted"))
      .map(([userTurnSeq, itemId]) => {
        const t = this.transcripts.get(itemId);
        return {
          userTurnSeq,
          status: t?.status === "completed" ? "completed" : t?.status === "failed" ? "failed" : "missing",
          transcript: t?.transcript ?? null,
          quality: t?.quality ?? null,
        };
      });
    if (tool === "propose_answers") turns = turns.slice(-GROUNDING_TURNS);
    return { kind: "utterances", turns };
  }

  private candidateOf(itemId: string): Candidate | undefined {
    const idx = this.itemCandidate.get(itemId);
    return idx === undefined ? undefined : this.candidates.get(idx);
  }

  private waitForTranscript(itemId: string, timeoutMs: number): Promise<void> {
    if (this.transcripts.get(itemId)?.status !== "pending") return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.record({ kind: "user_transcript_wait_timeout" });
        resolve();
      }, timeoutMs);
      const list = this.transcriptWaiters.get(itemId) ?? [];
      list.push(() => {
        clearTimeout(timer);
        resolve();
      });
      this.transcriptWaiters.set(itemId, list);
    });
  }

  private wake(itemId: string) {
    for (const fn of this.transcriptWaiters.get(itemId) ?? []) fn();
    this.transcriptWaiters.delete(itemId);
  }

  private trimUserTurns() {
    while (this.turnItems.size > MAX_USER_TURNS) {
      const oldest = this.turnItems.keys().next().value as number;
      const itemId = this.turnItems.get(oldest)!;
      this.turnItems.delete(oldest);
      this.transcripts.delete(itemId);
    }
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

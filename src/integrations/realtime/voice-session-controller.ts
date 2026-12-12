import type { Executor } from "../../core/harness/executor";
import type { ConfirmationEvidence, UtteranceTurn } from "../../core/harness/confirmation-evidence";
import { applyPresentation } from "../../core/harness/presentation";
import { assessTranscript, type TranscriptQuality } from "../../core/transcript/quality";
import { transcriptMentionsValue } from "../../core/harness/readback";
import { ERROR_MESSAGES } from "../../core/harness/errors";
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

type ServerEvent = { type: string; [k: string]: unknown };
type FunctionCallItem = { type: "function_call"; name: string; arguments: string; call_id?: string; status?: string };

const MAX_TIMELINE = 300;
const MAX_USER_TURNS = 20;

/** In-memory only, bounded; never logged, persisted or sent to the browser. */
interface UserTranscript {
  status: "pending" | "completed" | "failed";
  transcript: string | null;
  quality: TranscriptQuality | null;
}

/**
 * Consumes Realtime server events (from the sideband) in order. Executes only
 * finalized function calls, at response.done, never argument deltas. Calls
 * from cancelled responses or superseded turns are not applied.
 */
export class VoiceSessionController {
  readonly tracker = new VoiceTurnTracker();
  readonly timeline: TimelineEntry[] = [];
  private seq = 0;
  private queue: Promise<void> = Promise.resolve();
  /** Tool calls run on their own sequential queue so that a confirmation can
   *  wait for the user's transcript (which arrives as a later event). */
  private toolQueue: Promise<void> = Promise.resolve();
  private lastSpeechStoppedAt: number | null = null;
  private readonly turnItems = new Map<number, string>(); // userTurnSeq -> user item_id
  private readonly transcripts = new Map<string, UserTranscript>();
  private readonly transcriptWaiters = new Map<string, Array<() => void>>();

  constructor(
    private readonly deps: {
      scope: TrustedScope;
      repo: ApplicationStateRepository;
      execute: Executor;
      send: (event: Record<string, unknown>) => void;
      clock: () => number; // ms since session creation
      /** Max wait for the user's transcript before judging confirmation evidence. */
      transcriptWaitMs?: number;
    },
  ) {}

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

  private async process(event: ServerEvent): Promise<void> {
    const str = (k: string) => (typeof event[k] === "string" ? (event[k] as string) : undefined);
    switch (event.type) {
      case "session.created":
      case "session.updated":
        this.record({ kind: event.type });
        return;
      case "input_audio_buffer.speech_started":
        this.tracker.onSpeechStarted();
        this.record({ kind: "user_speech_started" });
        return;
      case "input_audio_buffer.speech_stopped":
        this.lastSpeechStoppedAt = this.deps.clock();
        this.record({ kind: "user_speech_stopped" });
        return;
      case "input_audio_buffer.committed": {
        const seq = this.tracker.onUserTurnCommitted();
        const itemId = str("item_id");
        if (itemId) {
          this.turnItems.set(seq, itemId);
          if (!this.transcripts.has(itemId)) this.transcripts.set(itemId, { status: "pending", transcript: null, quality: null });
          this.trimUserTurns();
        }
        this.record({ kind: "user_turn_committed", turnId: `turn_${seq}` });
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
        await this.onBufferEnded(str("response_id"), "interrupted");
        return;
      case "conversation.item.truncated":
        this.record({ kind: "assistant_audio_truncated" });
        return;
      case "error": {
        const err = event.error as { type?: string; code?: string | null } | undefined;
        this.record({ kind: "provider_error", code: String(err?.code ?? err?.type ?? "unknown").slice(0, 64) });
        return;
      }
      default:
        return; // deltas, transcripts, rate limits: not needed server-side
    }
  }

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
      const evidence = call.name === "confirm_answers" ? await this.utteranceEvidence(response.id) : undefined;
      const { result, event } = await this.deps.execute({
        scope: this.deps.scope,
        toolName: call.name,
        rawArguments: call.arguments,
        toolCallId: callId,
        turn: this.tracker.turnContext(response.id), // computed after the wait: newer speech => stale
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

    // Ask the model to continue only if the user has not started a newer turn;
    // otherwise VAD will create the next response for the user's new words.
    if (anyApplied && !this.tracker.isStale(response.id)) {
      this.deps.send({ type: "response.create" });
      this.record({ kind: "response_requested", responseId: response.id });
    }
  }

  /**
   * Evidence = the user's own transcribed turns up to the turn this response
   * answers. Waits (bounded) for that turn's transcript; anything missing is
   * passed as missing and evaluates as uncertain.
   */
  private async utteranceEvidence(responseId: string): Promise<ConfirmationEvidence> {
    const basis = this.tracker.getResponse(responseId)?.basisUserTurnSeq ?? 0;
    const basisItem = this.turnItems.get(basis);
    if (basisItem) await this.waitForTranscript(basisItem, this.deps.transcriptWaitMs ?? 3000);
    const turns: UtteranceTurn[] = [...this.turnItems.entries()]
      .filter(([seq]) => seq <= basis)
      .map(([userTurnSeq, itemId]) => {
        const t = this.transcripts.get(itemId);
        return {
          userTurnSeq,
          status: t?.status === "completed" ? "completed" : t?.status === "failed" ? "failed" : "missing",
          transcript: t?.transcript ?? null,
          quality: t?.quality ?? null,
        };
      });
    return { kind: "utterances", turns };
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

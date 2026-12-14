import type { TurnContext } from "./operations";

/**
 * Pure bookkeeping of Realtime turn order, fed by server events from the
 * sideband. It decides (a) which user turn a response answers, (b) whether a
 * response was superseded by new user speech, (c) the state version at
 * response start, and (d) which responses' audio was fully played or cut off.
 *
 * Playback is tracked at the output-buffer level: over WebRTC the server's
 * output audio buffer is continuous across responses (observed: one
 * output_audio_buffer.started for consecutive responses), so `stopped`
 * resolves every finished response still waiting to play as delivered, and
 * `cleared` resolves every response not yet fully played as interrupted.
 */
export interface ResponseRecord {
  responseId: string;
  basisUserTurnSeq: number;
  basisSpeechStarts: number;
  versionAtStart: number;
  status: "in_progress" | "completed" | "cancelled" | "failed" | "incomplete";
  hasAudio: boolean;
  /** Pending proposal IDs this response's transcript read back. */
  readBackProposalIds: string[];
  playback: "pending" | "delivered" | "interrupted" | "none";
}

const MAX_TRACKED_RESPONSES = 64;

export class VoiceTurnTracker {
  private userTurnSeq = 0;
  private speechStarts = 0;
  /** Speech segments (by speech-start index) judged to be noise by the input gate. */
  private readonly rejectedSpeech = new Set<number>();
  private readonly responses = new Map<string, ResponseRecord>();

  /** input_audio_buffer.speech_started (or a push-to-talk press). Returns the speech index. */
  onSpeechStarted(): number {
    this.speechStarts += 1;
    return this.speechStarts;
  }

  /**
   * The input gate rejected this speech segment: it no longer supersedes
   * responses that started before it (background noise must not fence a
   * legitimate tool call).
   */
  onSpeechRejected(speechIndex: number): void {
    this.rejectedSpeech.add(speechIndex);
    if (this.rejectedSpeech.size > 256) this.rejectedSpeech.delete(this.rejectedSpeech.values().next().value as number);
  }

  /** Speech indexes after `basis` that were not rejected (pending or accepted). */
  supersedingSpeech(basis: number): number[] {
    const out: number[] = [];
    for (let i = basis + 1; i <= this.speechStarts; i++) if (!this.rejectedSpeech.has(i)) out.push(i);
    return out;
  }

  get speechCount(): number {
    return this.speechStarts;
  }

  /** The most recent response still generating, if any. */
  activeResponse(): ResponseRecord | undefined {
    let found: ResponseRecord | undefined;
    for (const r of this.responses.values()) if (r.status === "in_progress") found = r;
    return found;
  }

  /** input_audio_buffer.committed: a finalized user turn. */
  onUserTurnCommitted(): number {
    this.userTurnSeq += 1;
    return this.userTurnSeq;
  }

  /** response.created */
  onResponseCreated(responseId: string, currentVersion: number): ResponseRecord {
    const record: ResponseRecord = {
      responseId,
      basisUserTurnSeq: this.userTurnSeq,
      basisSpeechStarts: this.speechStarts,
      versionAtStart: currentVersion,
      status: "in_progress",
      hasAudio: false,
      readBackProposalIds: [],
      playback: "pending",
    };
    this.responses.set(responseId, record);
    if (this.responses.size > MAX_TRACKED_RESPONSES) {
      const oldest = this.responses.keys().next().value;
      if (oldest !== undefined) this.responses.delete(oldest);
    }
    return record;
  }

  /** response.done */
  onResponseDone(
    responseId: string,
    status: ResponseRecord["status"],
    info: { hasAudio: boolean; readBackProposalIds: string[] } = { hasAudio: false, readBackProposalIds: [] },
  ): ResponseRecord | undefined {
    const record = this.responses.get(responseId);
    if (!record) return undefined;
    record.status = status;
    record.hasAudio = record.hasAudio || info.hasAudio;
    record.readBackProposalIds = info.readBackProposalIds;
    if (!record.hasAudio && record.playback === "pending") record.playback = "none";
    return record;
  }

  /** output_audio_buffer.started */
  onPlaybackStarted(responseId: string): void {
    const record = this.responses.get(responseId);
    if (record) record.hasAudio = true;
  }

  /** output_audio_buffer.stopped: buffer fully drained. */
  onBufferStopped(): ResponseRecord[] {
    const delivered: ResponseRecord[] = [];
    for (const r of this.responses.values()) {
      if (r.playback === "pending" && r.status !== "in_progress" && r.hasAudio) {
        r.playback = "delivered";
        delivered.push(r);
      }
    }
    return delivered;
  }

  /** output_audio_buffer.cleared: unplayed audio discarded (barge-in). */
  onBufferCleared(): ResponseRecord[] {
    const interrupted: ResponseRecord[] = [];
    for (const r of this.responses.values()) {
      if (r.playback === "pending") {
        r.playback = "interrupted";
        interrupted.push(r);
      }
    }
    return interrupted;
  }

  isStale(responseId: string): boolean {
    const record = this.responses.get(responseId);
    return !record || this.supersedingSpeech(record.basisSpeechStarts).length > 0;
  }

  turnContext(responseId: string): TurnContext {
    const record = this.responses.get(responseId);
    if (!record) {
      // Unknown response: treat as stale so no mutation is applied.
      return { turnId: "turn_unknown", responseId, userTurnSeq: -1, stale: true };
    }
    return {
      turnId: `turn_${record.basisUserTurnSeq}`,
      responseId,
      userTurnSeq: record.basisUserTurnSeq,
      stale: this.supersedingSpeech(record.basisSpeechStarts).length > 0,
    };
  }

  get currentUserTurnSeq(): number {
    return this.userTurnSeq;
  }

  getResponse(responseId: string): ResponseRecord | undefined {
    return this.responses.get(responseId);
  }
}

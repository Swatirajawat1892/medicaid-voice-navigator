import { assessTranscript, type TranscriptQuality } from "../../core/transcript/quality";

/**
 * Caption lifecycle (pure reducer, no React). Separates text RECEIVED from the
 * provider (generated transcript, arrives ahead of audio) from text DISPLAYED.
 *
 * Assistant phases:
 * - queued: text generated, audio not yet playing (nothing displayed).
 * - playing: local playback audible; text revealed progressively at an
 *   estimated speaking rate. Approximate: no word-level timing is available.
 * - played_estimate: estimate reached the end; awaiting confirmation that the
 *   audio actually finished.
 * - spoken: the server reported the output buffer drained AND local playback
 *   went silent -> the whole text is known to have been played.
 * - interrupted: barge-in/cancel/truncation. Text is frozen at the estimate,
 *   the rest is marked "not played", and the response/item are fenced so late
 *   transcript events cannot resurrect it.
 * Audio is never delayed for captions.
 */
export const CHARS_PER_SECOND = 15; // ~2.5-3 words/s speaking-rate estimate
export const DRAIN_FALLBACK_MS = 1500;
/** A long call has well over a hundred lines. In the browser only. */
const MAX_CAPTIONS = 600;

export type AssistantPhase = "queued" | "playing" | "played_estimate" | "spoken" | "interrupted";

export interface AssistantCaption {
  role: "assistant";
  key: string;
  itemId: string;
  responseId: string;
  received: string;
  transcriptDone: boolean;
  revealed: number;
  phase: AssistantPhase;
}

export interface UserCaption {
  role: "user";
  key: string;
  itemId: string;
  text: string;
  status: "pending" | "partial" | "final" | "failed";
  quality: TranscriptQuality | null;
}

export type Caption = AssistantCaption | UserCaption;

export interface CaptionState {
  captions: Caption[];
  fencedResponses: string[];
  fencedItems: string[];
  audible: boolean;
  drainPending: boolean;
  drainElapsedMs: number;
}

export const initialCaptionState: CaptionState = {
  captions: [],
  fencedResponses: [],
  fencedItems: [],
  audible: false,
  drainPending: false,
  drainElapsedMs: 0,
};

export type CaptionAction =
  | { type: "server_event"; event: Record<string, unknown> }
  | { type: "audible"; audible: boolean }
  | { type: "tick"; dtMs: number }
  | { type: "reset" };

const str = (e: Record<string, unknown>, k: string) => (typeof e[k] === "string" ? (e[k] as string) : "");
const isActive = (c: Caption): c is AssistantCaption =>
  c.role === "assistant" && (c.phase === "queued" || c.phase === "playing" || c.phase === "played_estimate");

function updateAssistant(state: CaptionState, itemId: string, fn: (c: AssistantCaption) => AssistantCaption): CaptionState {
  return { ...state, captions: state.captions.map((c) => (c.role === "assistant" && c.itemId === itemId ? fn(c) : c)) };
}

function updateUser(state: CaptionState, itemId: string, fn: (c: UserCaption) => UserCaption): CaptionState {
  const exists = state.captions.some((c) => c.role === "user" && c.itemId === itemId);
  const base: UserCaption = { role: "user", key: `u:${itemId}`, itemId, text: "", status: "pending", quality: null };
  const captions = exists
    ? state.captions.map((c) => (c.role === "user" && c.itemId === itemId ? fn(c) : c))
    : [...state.captions, fn(base)];
  return { ...state, captions: captions.slice(-MAX_CAPTIONS) };
}

function interrupt(state: CaptionState, match: (c: AssistantCaption) => boolean): CaptionState {
  const hit = state.captions.filter((c): c is AssistantCaption => isActive(c) && match(c));
  if (hit.length === 0) return state;
  return {
    ...state,
    drainPending: false,
    drainElapsedMs: 0,
    fencedResponses: [...new Set([...state.fencedResponses, ...hit.map((c) => c.responseId)])].slice(-50),
    fencedItems: [...new Set([...state.fencedItems, ...hit.map((c) => c.itemId)])].slice(-50),
    captions: state.captions.map((c): Caption => (c.role === "assistant" && hit.includes(c) ? { ...c, phase: "interrupted" } : c)),
  };
}

function finalizeDrain(state: CaptionState): CaptionState {
  return {
    ...state,
    drainPending: false,
    drainElapsedMs: 0,
    captions: state.captions.map((c): Caption => (isActive(c) && c.transcriptDone ? { ...c, phase: "spoken", revealed: c.received.length } : c)),
  };
}

export function captionReducer(state: CaptionState, action: CaptionAction): CaptionState {
  switch (action.type) {
    case "reset":
      return initialCaptionState;
    case "audible": {
      const next = { ...state, audible: action.audible };
      return !action.audible && state.drainPending ? finalizeDrain(next) : next;
    }
    case "tick": {
      let next = state;
      if (state.drainPending) {
        const elapsed = state.drainElapsedMs + action.dtMs;
        next = elapsed >= DRAIN_FALLBACK_MS ? finalizeDrain(state) : { ...state, drainElapsedMs: elapsed };
      }
      if (!next.audible) return next;
      // Reveal the earliest active caption; move on once it is fully revealed.
      let budget = (action.dtMs * CHARS_PER_SECOND) / 1000;
      const captions = next.captions.map((c): Caption => {
        if (budget <= 0 || !isActive(c)) return c;
        const target = c.received.length;
        const revealed = Math.min(target, c.revealed + budget);
        budget -= revealed - c.revealed;
        const done = c.transcriptDone && revealed >= target;
        if (!done) budget = 0; // stay on this caption until its text completes
        return { ...c, revealed, phase: done ? ("played_estimate" as const) : ("playing" as const) };
      });
      return { ...next, captions };
    }
    case "server_event": {
      const e = action.event;
      const itemId = str(e, "item_id");
      const responseId = str(e, "response_id");
      switch (e.type) {
        case "response.output_audio_transcript.delta": {
          if (!itemId || state.fencedItems.includes(itemId) || state.fencedResponses.includes(responseId)) return state;
          const exists = state.captions.some((c) => c.role === "assistant" && c.itemId === itemId);
          if (!exists) {
            const caption: AssistantCaption = {
              role: "assistant", key: `a:${itemId}`, itemId, responseId, received: "", transcriptDone: false, revealed: 0, phase: "queued",
            };
            state = { ...state, captions: [...state.captions, caption].slice(-MAX_CAPTIONS) };
          }
          return updateAssistant(state, itemId, (c) => (isActive(c) ? { ...c, received: c.received + str(e, "delta") } : c));
        }
        case "response.output_audio_transcript.done": {
          if (!itemId || state.fencedItems.includes(itemId) || state.fencedResponses.includes(responseId)) return state;
          if (!state.captions.some((c) => c.role === "assistant" && c.itemId === itemId)) {
            state = {
              ...state,
              captions: [...state.captions, { role: "assistant", key: `a:${itemId}`, itemId, responseId, received: "", transcriptDone: false, revealed: 0, phase: "queued" } as AssistantCaption].slice(-MAX_CAPTIONS),
            };
          }
          return updateAssistant(state, itemId, (c) => (isActive(c) ? { ...c, received: str(e, "transcript") || c.received, transcriptDone: true } : c));
        }
        case "output_audio_buffer.stopped":
          return state.audible ? { ...state, drainPending: true, drainElapsedMs: 0 } : finalizeDrain(state);
        case "output_audio_buffer.cleared":
          return interrupt(state, () => true);
        case "conversation.item.truncated":
          return interrupt(state, (c) => c.itemId === itemId);
        case "response.done": {
          const response = e.response as { id?: string; status?: string } | undefined;
          if (!response?.id || response.status === "completed") return state;
          return interrupt(state, (c) => c.responseId === response.id);
        }
        case "input_audio_buffer.committed":
          return itemId ? updateUser(state, itemId, (c) => c) : state;
        case "conversation.item.input_audio_transcription.delta":
          return itemId
            ? updateUser(state, itemId, (c) => (c.status === "final" ? c : { ...c, text: c.text + str(e, "delta"), status: "partial" }))
            : state;
        case "conversation.item.input_audio_transcription.completed": {
          const text = str(e, "transcript");
          const quality = assessTranscript(text, e.logprobs as { logprob: number }[] | null | undefined);
          return itemId ? updateUser(state, itemId, (c) => ({ ...c, text, status: "final", quality })) : state;
        }
        case "conversation.item.input_audio_transcription.failed":
          return itemId ? updateUser(state, itemId, (c) => ({ ...c, status: "failed" })) : state;
        default:
          return state;
      }
    }
  }
}

export type TurnDecision = "pending" | "accepted" | "rejected" | "clarify";

/**
 * How a user caption is presented, given the server input gate's decision for
 * its audio item. Rejected or unclear audio is never shown in the normal view
 * as something the applicant said; developers can see it, labeled as a raw
 * candidate.
 */
export function userCaptionView(
  c: UserCaption,
  decision: TurnDecision | undefined,
  reason: string | null | undefined,
  developer: boolean,
): { visible: boolean; label: string; candidate: boolean } {
  if (decision === "rejected" || decision === "clarify") {
    const why = (reason ?? decision).replaceAll("_", " ");
    return {
      visible: developer,
      label: decision === "clarify" ? `Not accepted, asked to repeat (${why}) · raw candidate` : `Ignored (${why}) · raw candidate, may be noise`,
      candidate: true,
    };
  }
  if (decision === "accepted") return { visible: true, label: "You", candidate: false };
  // Not decided yet (or gate off: no decision is reported).
  if (decision === "pending" || (c.status !== "final" && c.status !== "failed")) return { visible: true, label: "You? · checking", candidate: true };
  return { visible: true, label: "You", candidate: false };
}

/** Display text: cut at a word boundary unless the whole text is shown. */
export function displayedText(c: AssistantCaption): string {
  if (c.phase === "spoken") return c.received;
  const n = Math.floor(c.revealed);
  if (n >= c.received.length) return c.received;
  const cut = c.received.slice(0, n);
  const lastSpace = cut.lastIndexOf(" ");
  return lastSpace > 0 ? cut.slice(0, lastSpace) : "";
}

export function assistantLabel(c: AssistantCaption): string {
  switch (c.phase) {
    case "queued":
      return "generating";
    case "playing":
    case "played_estimate":
      return "speaking · captions approximate";
    case "spoken":
      return "spoken";
    case "interrupted":
      return "interrupted · rest not played";
  }
}

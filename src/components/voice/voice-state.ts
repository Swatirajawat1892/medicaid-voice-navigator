import type { VoiceSession } from "./session";

/**
 * The one state the person sees and hears about. Derived from what the voice
 * session reported: connection, microphone, provider events, playback and the
 * server's decision about each turn. No timers and nothing made up.
 */
export type VoiceState =
  | "ready" | "connecting" | "microphone" | "listening" | "hearing" | "processing" | "speaking" | "confirming" | "interrupted" | "paused" | "muted" | "reconnecting" | "disconnected" | "ended";

export type VoiceSignals = Pick<VoiceSession, "phase" | "error" | "muted" | "paused" | "userSpeaking" | "modelAudioStreaming" | "playbackAudible" | "captions" | "turns" | "snapshot" | "holdToTalk" | "talking">;

export function deriveVoiceState(v: VoiceSignals): VoiceState {
  switch (v.phase) {
    case "idle": return "ready";
    case "requesting_mic": return "microphone";
    case "connecting": return "connecting";
    case "error": return "disconnected";
    case "ending": case "ended": return "ended";
    case "connected":
  }
  if (v.error === "WEBRTC_DISCONNECTED") return "reconnecting";
  if (v.paused) return "paused";
  if ((v.userSpeaking || v.talking) && !v.muted) return "hearing";
  if (v.playbackAudible || v.modelAudioStreaming) return "speaking";
  if (v.muted) return "muted";
  // The latest thing said that counts. Ignored noise is not something the person said.
  const last = v.captions.captions.filter((c) => c.role === "assistant" || v.turns[c.itemId]?.decision !== "rejected").at(-1);
  if (last === undefined || last.role === "user" || last.phase === "queued") return "processing";
  if (last.phase === "interrupted") return "interrupted";
  const c = v.snapshot?.conversation;
  return c?.kind === "confirm" && c.readBack === "delivered" ? "confirming" : "listening";
}

export interface VoiceStateText {
  label: string;
  /** What the person can do now. */
  hint: string;
  /** Read out by screen readers. Null for states that change every few seconds: the assistant's own voice is enough. */
  announce: string | null;
}
export const voiceStateText: Record<VoiceState, VoiceStateText> = {
  ready: { label: "Ready when you are", hint: "", announce: null },
  connecting: { label: "Connecting", hint: "This takes a few seconds", announce: "Connecting the voice assistant." },
  microphone: { label: "Waiting for the microphone", hint: "Choose “Allow” in your browser", announce: "Your browser is asking to use the microphone. Choose Allow." },
  listening: { label: "Listening", hint: "Go ahead", announce: null },
  hearing: { label: "Hearing you", hint: "Take your time", announce: null },
  processing: { label: "One moment", hint: "Working on it", announce: null },
  speaking: { label: "Speaking", hint: "You can interrupt", announce: null },
  confirming: { label: "Waiting for your yes", hint: "Say yes, or say what to change", announce: "Waiting for you to confirm the answer." },
  interrupted: { label: "Stopped", hint: "Go ahead, I’m listening", announce: "The assistant stopped speaking." },
  paused: { label: "Paused", hint: "The microphone is off", announce: "Paused. The microphone is off." },
  muted: { label: "Microphone muted", hint: "Unmute it to answer", announce: "Microphone muted." },
  reconnecting: { label: "Connection unstable", hint: "Trying to reconnect", announce: "The voice connection is unstable." },
  disconnected: { label: "Not connected", hint: "", announce: "The voice assistant is not connected." },
  ended: { label: "Conversation ended", hint: "", announce: "The conversation has ended." },
};

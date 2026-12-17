import type { InputTurnView, SessionSnapshot } from "./types";
import type { useVoiceSession } from "./use-voice-session";

type Live = ReturnType<typeof useVoiceSession>;

/**
 * What the application page needs from a voice session. The real session
 * (use-voice-session.ts) and the simulated one of the demo (src/demo) both
 * provide it, so every screen behaves the same with either.
 */
export interface VoiceSession
  extends Pick<
    Live,
    | "phase" | "error" | "muted" | "paused" | "userSpeaking" | "modelAudioStreaming" | "playbackAudible" | "captions" | "holdToTalk" | "talking" | "turns"
    | "start" | "stop" | "toggleMute" | "pause" | "resume" | "interrupt" | "toggleHoldToTalk" | "talk" | "repeatQuestion" | "applicationChanged" | "bindAudio"
  > {
  snapshot: { session: Pick<SessionSnapshot["session"], "status" | "endReason">; inputTurns: InputTurnView[]; conversation?: SessionSnapshot["conversation"] } | null;
}
export type ConversationView = NonNullable<NonNullable<VoiceSession["snapshot"]>["conversation"]>;

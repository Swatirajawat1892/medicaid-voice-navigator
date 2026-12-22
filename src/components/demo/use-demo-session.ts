"use client";

import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import type { DemoApplication } from "@/demo/application";
import type { Persona } from "@/demo/persona";
import { SimulatedCall } from "@/demo/simulated-call";
import { captionReducer, initialCaptionState } from "../voice/caption-model";
import { microphoneOpen, newMicrophone } from "../voice/microphone";
import type { VoiceSession } from "../voice/session";
import type { InputTurnView, Phase } from "../voice/types";

const CAPTION_TICK_MS = 50;

/**
 * The demo's stand-in for use-voice-session.ts. Same interface and the same
 * event handling; the events come from the simulated call instead of a data
 * channel. No microphone, no sound, no request.
 */
export function useDemoSession(app: DemoApplication, persona: () => Persona, speed: number): VoiceSession {
  const [phase, setPhase] = useState<Phase>("idle");
  const [muted, setMuted] = useState(false);
  const [paused, setPaused] = useState(false);
  const [holdToTalk, setHoldToTalk] = useState(false);
  const [talking, setTalking] = useState(false);
  const [userSpeaking, setUserSpeaking] = useState(false);
  const [modelAudioStreaming, setModelAudioStreaming] = useState(false);
  const [playbackAudible, setPlaybackAudible] = useState(false);
  const [captions, dispatchCaption] = useReducer(captionReducer, initialCaptionState);
  const [turns, setTurns] = useState<Record<string, InputTurnView>>({});
  const [snapshot, setSnapshot] = useState<VoiceSession["snapshot"]>(null);
  const call = useRef<SimulatedCall | null>(null);
  const tick = useRef<ReturnType<typeof setInterval> | null>(null);
  const attempt = useRef(0);
  const wanted = useRef(newMicrophone());
  const pace = useRef(speed);
  useEffect(() => { pace.current = speed; }, [speed]);

  const publish = useCallback(() => {
    const c = call.current;
    if (!c) return;
    const inputTurns = c.controller.inputTurns();
    setSnapshot({ session: { status: "connected", endReason: null }, inputTurns, conversation: c.conversation.snapshot() });
    setTurns((t) => ({ ...t, ...Object.fromEntries(inputTurns.map((x) => [x.itemId, x])) }));
  }, []);

  const onEvent = useCallback((event: { type: string }) => {
    dispatchCaption({ type: "server_event", event });
    switch (event.type) {
      case "input_audio_buffer.speech_started": return setUserSpeaking(true);
      case "input_audio_buffer.speech_stopped": return setUserSpeaking(false);
      case "output_audio_buffer.started":
        setModelAudioStreaming(true);
        if (wanted.current.paused) setTimeout(() => call.current?.interrupt(), 0);
        return;
      case "output_audio_buffer.stopped": case "output_audio_buffer.cleared": return setModelAudioStreaming(false);
    }
  }, []);

  const cleanup = useCallback(() => {
    attempt.current++;
    call.current?.end();
    call.current = null;
    if (tick.current) clearInterval(tick.current);
    tick.current = null;
    Object.assign(wanted.current, { paused: false, pressed: false });
    setPaused(false);
    setTalking(false);
    setUserSpeaking(false);
    setModelAudioStreaming(false);
    setPlaybackAudible(false);
    dispatchCaption({ type: "audible", audible: false });
  }, []);
  useEffect(() => cleanup, [cleanup]);

  const start = useCallback(async () => {
    cleanup();
    const mine = attempt.current;
    dispatchCaption({ type: "reset" });
    setTurns({});
    setSnapshot(null);
    setMuted(false);
    wanted.current.muted = false;
    setPhase("connecting");
    const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms / pace.current));
    await sleep(900);
    if (mine !== attempt.current) return;
    const c = await SimulatedCall.start({ app, persona: persona(), onEvent, onAudible: (audible) => { setPlaybackAudible(audible); dispatchCaption({ type: "audible", audible }); }, onChange: publish, sleep });
    if (mine !== attempt.current) return c.end();
    call.current = c;
    c.setMicrophone(microphoneOpen(wanted.current));
    tick.current = setInterval(() => dispatchCaption({ type: "tick", dtMs: CAPTION_TICK_MS * pace.current }), CAPTION_TICK_MS);
    setPhase("connected");
    publish();
  }, [app, persona, onEvent, publish, cleanup]);

  const stop = useCallback(async () => {
    cleanup();
    setPhase("ended");
  }, [cleanup]);

  /** The same rules as in the real session, without the moment after letting go: nobody really speaks. */
  const want = (change: Partial<ReturnType<typeof newMicrophone>>) => {
    const m = Object.assign(wanted.current, change);
    call.current?.setMicrophone(microphoneOpen(m));
    setMuted(m.muted);
    setPaused(m.paused);
    setHoldToTalk(m.hold);
    setTalking(m.pressed);
  };

  return {
    phase, error: null, muted, paused, holdToTalk, talking, userSpeaking, modelAudioStreaming, playbackAudible, captions, turns, snapshot, start, stop,
    bindAudio: useCallback(() => undefined, []),
    toggleMute: () => want({ muted: !wanted.current.muted }),
    toggleHoldToTalk: () => want({ hold: !wanted.current.hold, muted: false, pressed: false }),
    talk: (down) => {
      const m = wanted.current;
      if (m.pressed === down || (down && (!m.hold || m.paused))) return;
      if (down) call.current?.interrupt();
      want({ pressed: down });
    },
    interrupt: async () => call.current?.interrupt(),
    pause: () => { if (wanted.current.paused) return; want({ paused: true, pressed: false }); call.current?.interrupt(); },
    resume: () => { if (!wanted.current.paused) return; want({ paused: false }); call.current?.repeatQuestion(); },
    repeatQuestion: async () => call.current?.repeatQuestion(),
    applicationChanged: useCallback(async () => { await call.current?.applicationChanged(); }, []),
  };
}

"use client";

import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import type { DemoApplication } from "@/demo/application";
import type { Persona } from "@/demo/persona";
import { SimulatedCall } from "@/demo/simulated-call";
import { captionReducer, initialCaptionState } from "../voice/caption-model";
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
  const pausedNow = useRef(false);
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
        if (pausedNow.current) setTimeout(() => call.current?.interrupt(), 0);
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
    pausedNow.current = false;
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
    setPhase("connecting");
    const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms / pace.current));
    await sleep(900);
    if (mine !== attempt.current) return;
    const c = await SimulatedCall.start({ app, persona: persona(), onEvent, onAudible: (audible) => { setPlaybackAudible(audible); dispatchCaption({ type: "audible", audible }); }, onChange: publish, sleep });
    if (mine !== attempt.current) return c.end();
    call.current = c;
    c.setMicrophone(!holdToTalk);
    tick.current = setInterval(() => dispatchCaption({ type: "tick", dtMs: CAPTION_TICK_MS * pace.current }), CAPTION_TICK_MS);
    setPhase("connected");
    publish();
  }, [app, persona, onEvent, publish, cleanup, holdToTalk]);

  const stop = useCallback(async () => {
    cleanup();
    setPhase("ended");
  }, [cleanup]);

  return {
    phase, error: null, muted, paused, holdToTalk, talking, userSpeaking, modelAudioStreaming, playbackAudible, captions, turns, snapshot, start, stop,
    bindAudio: useCallback(() => undefined, []),
    toggleMute: () => { call.current?.setMicrophone(muted); setMuted(!muted); },
    toggleHoldToTalk: () => { call.current?.setMicrophone(holdToTalk); setMuted(false); setTalking(false); setHoldToTalk(!holdToTalk); },
    talk: (down) => {
      if (down && !talking) { call.current?.interrupt(); call.current?.setMicrophone(true); }
      if (!down) call.current?.setMicrophone(false);
      setTalking(down);
    },
    interrupt: async () => call.current?.interrupt(),
    pause: () => { pausedNow.current = true; setPaused(true); call.current?.setMicrophone(false); call.current?.interrupt(); },
    resume: () => { pausedNow.current = false; setPaused(false); call.current?.setMicrophone(!muted && !holdToTalk); call.current?.repeatQuestion(); },
    repeatQuestion: async () => call.current?.repeatQuestion(),
    applicationChanged: useCallback(async () => { await call.current?.applicationChanged(); }, []),
  };
}

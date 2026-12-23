"use client";

import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { captionReducer, initialCaptionState } from "./caption-model";
import { createMicGate, type MicGate } from "./speech-gate";
import { microphoneOpen, newMicrophone } from "./microphone";
import { PlaybackMonitor, type PlaybackMetricKind } from "./playback-monitor";
import type { InputTurnView, Phase, SessionSnapshot } from "./types";

const API = "/voice-api"; // Next.js rewrite -> Mastra /voice/*
const POLL_MS = 500;
const CAPTION_TICK_MS = 50;
/** Fallback if the server does not send constraints (it always should). */
/** The assistant gets quieter, not silent, while somebody speaks: the server decides whether it stops. */
const DUCKED_VOLUME = 0.4;
/** After letting go of the talk button the microphone stays open briefly, so that the last sound is not cut off. */
const RELEASE_MS = 300;
const DEFAULT_MIC = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };

/** Every RTCPeerConnection this page created and has not closed (diagnostics: detect leaks). */
const livePeerConnections = new Set<RTCPeerConnection>();

type MicConstraints = typeof DEFAULT_MIC;
type MicSettings = MicConstraints & { speechGate?: boolean };

interface Active {
  attempt: number;
  sessionId: string | null;
  token: string | null;
  pc: RTCPeerConnection | null;
  dc: RTCDataChannel | null;
  mic: MediaStream | null;
  monitor: PlaybackMonitor | null;
  gate: MicGate | null;
  /** The assistant is audible, or its audio is still arriving. */
  streaming: boolean;
  audible: boolean;
  poll: ReturnType<typeof setInterval> | null;
  tick: ReturnType<typeof setInterval> | null;
}

export interface LocalMetric {
  kind: PlaybackMetricKind;
  valueMs: number;
  at: number;
}

/**
 * `openSession` starts the server session. The default is the isolated
 * first-name test; a saved application passes its own, which exchanges the
 * page's permission for a voice session (TASK-003D).
 */
const openFirstNameTest = () => fetch(`${API}/sessions`, { method: "POST" });
/** Starts a voice session with a single-use grant. The grant goes into the request body only. */
export const openApplicationSession = (grant: string) => fetch(`${API}/application-sessions`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ grant }) });

export function useVoiceSession(openSession: () => Promise<Response> = openFirstNameTest) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [muted, setMuted] = useState(false);
  /** Hold-to-talk: the microphone is open only while the button is held. For noisy places. */
  const [holdToTalk, setHoldToTalk] = useState(false);
  const [talking, setTalking] = useState(false);
  /** Paused by the person: the microphone is closed and the assistant stays quiet until they go on. */
  const [paused, setPaused] = useState(false);
  /** What was asked for last, at once and not with the next render: buttons can be pressed faster than that. */
  const wanted = useRef(newMicrophone());
  const release = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pressedAt = useRef<number | null>(null);
  /** Gate decisions of the whole call; the snapshot has only the latest. */
  const [turns, setTurns] = useState<Record<string, InputTurnView>>({});
  const [userSpeaking, setUserSpeaking] = useState(false);
  const [modelAudioStreaming, setModelAudioStreaming] = useState(false);
  const [playbackAudible, setPlaybackAudible] = useState(false);
  const [captions, dispatchCaption] = useReducer(captionReducer, initialCaptionState);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [typedError, setTypedError] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<SessionSnapshot | null>(null);
  const [metrics, setMetrics] = useState<LocalMetric[]>([]);
  /** Browser-only mic facts; the device label never leaves the browser. */
  const [micInfo, setMicInfo] = useState<({ label: string } & Record<string, unknown>) | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  /** Callback ref for the remote-audio element (keeps refs out of render output). */
  const bindAudio = useCallback((el: HTMLAudioElement | null) => {
    audioRef.current = el;
  }, []);
  const active = useRef<Active>({ attempt: 0, sessionId: null, token: null, pc: null, dc: null, mic: null, monitor: null, gate: null, streaming: false, audible: false, poll: null, tick: null });

  const headers = () => ({ "x-voice-session-token": active.current.token ?? "" });

  const setVolume = (v: number) => { if (audioRef.current) audioRef.current.volume = v; };
  const tellGate = useCallback((s: { streaming?: boolean; audible?: boolean }) => {
    const a = active.current;
    Object.assign(a, s);
    a.gate?.setSpeaking(a.streaming || a.audible);
    if (!a.streaming && !a.audible) setVolume(1);
  }, []);
  /** Stops what the assistant is saying. The server does it; nothing in the application changes. */
  const interrupt = useCallback(async (reason?: "speech") => {
    const { sessionId, token } = active.current;
    if (!sessionId || !token) return;
    await fetch(`${API}/sessions/${sessionId}/interrupt${reason ? `?reason=${reason}` : ""}`, { method: "POST", headers: { "x-voice-session-token": token } }).catch(() => undefined);
  }, []);
  const sendMetric = useCallback((kind: string, valueMs: number) => {
    const { sessionId, token } = active.current;
    if (!sessionId || !token) return;
    void fetch(`${API}/sessions/${sessionId}/client-metrics`, { method: "POST", headers: { "x-voice-session-token": token, "Content-Type": "application/json" }, body: JSON.stringify({ kind, valueMs: Math.min(60_000, Math.max(0, Math.round(valueMs))) }) }).catch(() => undefined);
  }, []);

  const fetchState = useCallback(async () => {
    const { sessionId, token } = active.current;
    if (!sessionId || !token) return;
    try {
      const res = await fetch(`${API}/sessions/${sessionId}/state`, { headers: { "x-voice-session-token": token }, cache: "no-store" });
      if (!res.ok) return;
      const next = (await res.json()) as SessionSnapshot;
      setSnapshot(next);
      setTurns((t) => ({ ...t, ...Object.fromEntries(next.inputTurns.map((x) => [x.itemId, x])) }));
    } catch {
      /* transient; next poll retries */
    }
  }, []);

  // Display-only handling of provider events on the data channel. Form state
  // never derives from these; it comes from the backend snapshot.
  const onServerEvent = useCallback((raw: string) => {
    let ev: Record<string, unknown>;
    try {
      ev = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }
    dispatchCaption({ type: "server_event", event: ev });
    switch (ev.type) {
      case "input_audio_buffer.speech_started":
        setUserSpeaking(true);
        active.current.monitor?.markUserSpeechStarted();
        break;
      case "input_audio_buffer.speech_stopped":
        setUserSpeaking(false);
        active.current.monitor?.markSpeechStopped();
        break;
      case "output_audio_buffer.started":
        // A new reply is heard at full volume, also after one that was silenced by an interruption.
        setVolume(1);
        setModelAudioStreaming(true);
        tellGate({ streaming: true });
        // A reply that was already on its way when the person paused.
        if (wanted.current.paused) void interrupt();
        break;
      case "output_audio_buffer.stopped":
        tellGate({ streaming: false });
        setModelAudioStreaming(false);
        break;
      case "output_audio_buffer.cleared":
        tellGate({ streaming: false });
        setModelAudioStreaming(false);
        break;
      case "error": {
        const err = ev.error as { code?: string; type?: string } | undefined;
        setError(`PROVIDER_${String(err?.code ?? err?.type ?? "ERROR").toUpperCase()}`);
        break;
      }
    }
  }, [tellGate, interrupt]);

  /**
   * Closes or opens everything that sound goes through. The speech gate keeps the last seconds and can pass them on later,
   * so its outgoing track is closed too, not only the microphone.
   */
  const applyMicrophone = useCallback(() => {
    const { mic, gate } = active.current, open = microphoneOpen(wanted.current);
    mic?.getAudioTracks().forEach((t) => (t.enabled = open));
    if (!gate) return;
    gate.track.enabled = open;
    gate.setForced(open && wanted.current.hold);
  }, []);
  /** Ends a press. Without `ending`, also one that was let go a moment ago: no timer and no open gate is left over. */
  const letGo = useCallback((ending: boolean) => {
    if (release.current) clearTimeout(release.current);
    release.current = null;
    const m = wanted.current;
    if (pressedAt.current !== null) sendMetric("talk_released", performance.now() - pressedAt.current);
    pressedAt.current = null;
    m.pressed = false;
    m.ending = ending;
    setTalking(false);
    if (ending) release.current = setTimeout(() => { m.ending = false; release.current = null; applyMicrophone(); }, RELEASE_MS);
  }, [sendMetric, applyMicrophone]);

  const cleanup = useCallback(() => {
    const a = active.current;
    letGo(false);
    wanted.current.paused = false;
    if (a.poll) clearInterval(a.poll);
    if (a.tick) clearInterval(a.tick);
    a.monitor?.stop();
    a.gate?.close();
    try {
      a.dc?.close();
    } catch {
      /* already closed */
    }
    a.pc?.getSenders().forEach((s) => s.track?.stop());
    a.pc?.close();
    if (a.pc) livePeerConnections.delete(a.pc);
    a.mic?.getTracks().forEach((t) => t.stop());
    if (audioRef.current) {
      audioRef.current.srcObject = null;
      audioRef.current.volume = 1;
      audioRef.current.muted = false;
    }
    setPaused(false);
    Object.assign(a, { pc: null, dc: null, mic: null, monitor: null, gate: null, streaming: false, audible: false, poll: null, tick: null });
    dispatchCaption({ type: "audible", audible: false });
    setUserSpeaking(false);
    setModelAudioStreaming(false);
    setPlaybackAudible(false);
  }, [letGo]);

  const endRemote = useCallback((keepalive = false) => {
    const { sessionId, token } = active.current;
    if (!sessionId || !token) return Promise.resolve();
    return fetch(`${API}/sessions/${sessionId}/end`, { method: "POST", headers: { "x-voice-session-token": token }, keepalive })
      .then(() => undefined)
      .catch(() => undefined);
  }, []);

  const fail = useCallback(
    async (code: string) => {
      setError(code);
      setPhase("error");
      cleanup();
      await endRemote();
      await fetchState();
    },
    [cleanup, endRemote, fetchState],
  );

  /** Metadata only: actual applied mic settings and connection counts (no device labels). */
  const reportClientAudio = useCallback(async (mic: MediaStream, requested: MicConstraints) => {
    const { sessionId, token } = active.current;
    if (!sessionId || !token) return;
    const tracks = mic.getAudioTracks();
    const settings = (tracks[0]?.getSettings() ?? {}) as MediaTrackSettings;
    const bool = (v: unknown) => (typeof v === "boolean" ? v : null);
    const int = (v: unknown) => (typeof v === "number" ? Math.round(v) : null);
    const report = {
      audioTracks: tracks.length,
      liveAudioTracks: tracks.filter((t) => t.readyState === "live").length,
      peerConnections: [...livePeerConnections].filter((p) => p.connectionState !== "closed").length,
      settings: {
        echoCancellation: bool(settings.echoCancellation),
        noiseSuppression: bool(settings.noiseSuppression),
        autoGainControl: bool(settings.autoGainControl),
        sampleRate: int(settings.sampleRate),
        channelCount: int(settings.channelCount),
      },
      requested,
      speechGate: active.current.gate !== null,
      automated: navigator.webdriver === true,
    };
    setMicInfo({ label: tracks[0]?.label ?? "", ...report });
    await fetch(`${API}/sessions/${sessionId}/client-audio`, {
      method: "POST",
      headers: { "x-voice-session-token": token, "Content-Type": "application/json" },
      body: JSON.stringify(report),
    }).catch(() => undefined);
  }, []);

  const start = useCallback(async () => {
    const attempt = ++active.current.attempt;
    const stale = () => attempt !== active.current.attempt;
    setError(null);
    setConfirmError(null);
    setTypedError(null);
    dispatchCaption({ type: "reset" });
    setMetrics([]);
    setSnapshot(null);
    setTurns({});
    setMuted(false);
    wanted.current.muted = false;

    // The server owns the audio configuration, including mic constraints, so
    // the session is created before the microphone is opened.
    setPhase("connecting");
    let body: { sessionId?: string; sessionToken?: string; error?: string; mic?: MicSettings };
    try {
      const created = await openSession();
      body = (await created.json()) as typeof body;
      if (!created.ok || !body.sessionId || !body.sessionToken) return void (await fail(body.error ?? "SESSION_CREATE_FAILED"));
    } catch {
      return void (await fail("SESSION_CREATE_FAILED"));
    }
    if (stale()) return;
    active.current.sessionId = body.sessionId;
    active.current.token = body.sessionToken;
    const { speechGate = false, ...constraints } = body.mic ?? {};
    const requested: MicConstraints = { ...DEFAULT_MIC, ...constraints, echoCancellation: true, noiseSuppression: true };

    setPhase("requesting_mic");
    let mic: MediaStream;
    try {
      mic = await navigator.mediaDevices.getUserMedia({ audio: requested });
    } catch (err) {
      const name = err instanceof DOMException ? err.name : "";
      return void (await fail(name === "NotAllowedError" ? "MIC_PERMISSION_DENIED" : name === "NotFoundError" ? "NO_MICROPHONE" : "MIC_UNAVAILABLE"));
    }
    if (stale()) return mic.getTracks().forEach((t) => t.stop());
    active.current.mic = mic;
    if (speechGate) {
      const gate = await createMicGate(mic, (e) => {
        if (e.kind === "perhaps_speech") {
          setVolume(DUCKED_VOLUME);
          return sendMetric("possible_speech", 0);
        }
        if (e.kind === "sound_held") {
          setVolume(1);
          return sendMetric("sound_held", e.ms);
        }
        sendMetric(e.reason, e.ms);
        if (e.reason === "sustained_speech") {
          // The user talks over the assistant: silence it here at once instead of waiting until the provider
          // has heard the held speech, and stop the reply there too (it then counts as not delivered).
          setVolume(0);
          active.current.monitor?.markSpeechPassed(e.sinceOnsetMs);
          void interrupt("speech");
        } else setVolume(1);
      });
      if (stale()) {
        gate?.close();
        return mic.getTracks().forEach((t) => t.stop());
      }
      active.current.gate = gate;
    }
    applyMicrophone();
    setPhase("connecting");

    try {
      active.current.poll = setInterval(() => void fetchState(), POLL_MS);
      active.current.tick = setInterval(() => dispatchCaption({ type: "tick", dtMs: CAPTION_TICK_MS }), CAPTION_TICK_MS);

      const pc = new RTCPeerConnection();
      active.current.pc = pc;
      livePeerConnections.add(pc);
      pc.ontrack = (e) => {
        const stream = e.streams[0];
        if (!stream || !audioRef.current) return;
        audioRef.current.srcObject = stream;
        void audioRef.current.play().catch(() => setError("AUDIO_PLAYBACK_BLOCKED"));
        active.current.monitor?.stop();
        active.current.monitor = new PlaybackMonitor(
          stream,
          (kind, valueMs) => {
            const rounded = Math.round(valueMs);
            setMetrics((m) => [...m.slice(-39), { kind, valueMs: rounded, at: Date.now() }]);
            sendMetric(kind, rounded);
          },
          (audible) => {
            setPlaybackAudible(audible);
            tellGate({ audible });
            dispatchCaption({ type: "audible", audible });
          },
        );
      };
      pc.onconnectionstatechange = () => {
        if (stale()) return;
        if (pc.connectionState === "connected") {
          setPhase("connected");
          setError((e) => (e === "WEBRTC_DISCONNECTED" ? null : e));
          void reportClientAudio(mic, requested);
          if (wanted.current.hold) sendMetric("hold_to_talk_on", 0);
        }
        if (pc.connectionState === "failed") void fail("WEBRTC_FAILED");
        if (pc.connectionState === "disconnected") setError("WEBRTC_DISCONNECTED");
      };
      for (const track of active.current.gate ? [active.current.gate.track] : mic.getAudioTracks()) pc.addTrack(track, mic);

      const dc = pc.createDataChannel("oai-events"); // must exist before the offer
      active.current.dc = dc;
      dc.onmessage = (e) => onServerEvent(String(e.data));

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      if (stale()) return;
      const answer = await fetch(`${API}/sessions/${body.sessionId}/call`, {
        method: "POST",
        headers: { ...headers(), "Content-Type": "application/sdp" },
        body: offer.sdp ?? "",
      });
      if (!answer.ok) {
        const errBody = (await answer.json().catch(() => ({}))) as { error?: string };
        return void (await fail(errBody.error ?? "CALL_FAILED"));
      }
      const answerSdp = await answer.text();
      if (stale()) return;
      await pc.setRemoteDescription({ type: "answer", sdp: answerSdp });
    } catch {
      if (!stale()) await fail("CONNECT_FAILED");
    }
  }, [fail, fetchState, onServerEvent, openSession, reportClientAudio, sendMetric, tellGate, applyMicrophone, interrupt]);

  /** Deliberate typed input of the first name (becomes a proposal, not a confirmation). */
  const proposeTyped = useCallback(
    async (value: string, expectedVersion: number) => {
      const { sessionId, token } = active.current;
      if (!sessionId || !token) return;
      setTypedError(null);
      try {
        const res = await fetch(`${API}/sessions/${sessionId}/propose`, {
          method: "POST",
          headers: { "x-voice-session-token": token, "Content-Type": "application/json" },
          body: JSON.stringify({ value, expectedVersion }),
        });
        const body = (await res.json()) as { ok?: boolean; code?: string; error?: string };
        if (!res.ok || body.ok === false) setTypedError(body.code ?? body.error ?? "TYPED_INPUT_FAILED");
      } catch {
        setTypedError("TYPED_INPUT_FAILED");
      }
      await fetchState();
    },
    [fetchState],
  );

  const stop = useCallback(async () => {
    active.current.attempt += 1; // invalidates any in-flight start()
    setPhase("ending");
    cleanup();
    await endRemote();
    await fetchState();
    setPhase("ended");
  }, [cleanup, endRemote, fetchState]);

  /** Explicit on-screen confirmation of the displayed proposal. */
  const confirmOnScreen = useCallback(
    async (proposalId: string, expectedVersion: number) => {
      const { sessionId, token } = active.current;
      if (!sessionId || !token) return;
      setConfirmError(null);
      try {
        const res = await fetch(`${API}/sessions/${sessionId}/confirm`, {
          method: "POST",
          headers: { "x-voice-session-token": token, "Content-Type": "application/json" },
          body: JSON.stringify({ proposalId, expectedVersion }),
        });
        const body = (await res.json()) as { ok?: boolean; code?: string; error?: string };
        if (!res.ok || body.ok === false) setConfirmError(body.code ?? body.error ?? "CONFIRM_FAILED");
      } catch {
        setConfirmError("CONFIRM_FAILED");
      }
      await fetchState();
    },
    [fetchState],
  );

  /** Tells the voice server that the page saved a change. The server reads the application itself. */
  const applicationChanged = useCallback(async () => {
    const { sessionId, token } = active.current;
    if (!sessionId || !token) return;
    await fetch(`${API}/sessions/${sessionId}/application-changed`, { method: "POST", headers: { "x-voice-session-token": token } }).catch(() => undefined);
  }, []);

  /** Asks the voice server to say the current question again. */
  const repeatQuestion = useCallback(async () => {
    const { sessionId, token } = active.current;
    if (!sessionId || !token) return;
    await fetch(`${API}/sessions/${sessionId}/repeat-question`, { method: "POST", headers: { "x-voice-session-token": token } }).catch(() => undefined);
  }, []);

  const toggleHoldToTalk = useCallback(() => {
    const m = wanted.current;
    letGo(false);
    m.hold = !m.hold;
    m.muted = false;
    applyMicrophone();
    setMuted(false);
    setHoldToTalk(m.hold);
    sendMetric(m.hold ? "hold_to_talk_on" : "hold_to_talk_off", 0);
  }, [letGo, applyMicrophone, sendMetric]);
  /** Pressing also stops the assistant at once. Ignored while paused; letting go of nothing does nothing. */
  const talk = useCallback((down: boolean) => {
    const m = wanted.current;
    if (down) {
      if (!m.hold || m.paused || m.pressed || !active.current.mic) return;
      letGo(false);
      m.pressed = true;
      pressedAt.current = performance.now();
      setTalking(true);
      sendMetric("talk_pressed", 0);
      applyMicrophone();
      void interrupt();
    } else if (m.pressed) {
      letGo(true);
      applyMicrophone();
    }
  }, [letGo, applyMicrophone, sendMetric, interrupt]);

  const toggleMute = useCallback(() => {
    const m = wanted.current;
    m.muted = !m.muted;
    applyMicrophone();
    setMuted(m.muted);
  }, [applyMicrophone]);

  /** Closes the microphone and stops the assistant. The connection stays open, so going on is immediate. */
  const pause = useCallback(() => {
    const m = wanted.current;
    if (m.paused || !active.current.mic) return;
    m.paused = true;
    letGo(false); // A button that is still held has to be pressed again after the pause.
    applyMicrophone();
    setPaused(true);
    if (audioRef.current) audioRef.current.muted = true;
    void interrupt();
  }, [letGo, applyMicrophone, interrupt]);
  /** Opens the microphone again, unless it was muted or is opened by holding a button, and hears the question again. */
  const resume = useCallback(() => {
    if (!wanted.current.paused) return;
    wanted.current.paused = false;
    applyMicrophone();
    setPaused(false);
    if (audioRef.current) audioRef.current.muted = false;
    void repeatQuestion();
  }, [applyMicrophone, repeatQuestion]);

  // Cleanup on unmount and page hide: release mic, close peer, end the call.
  useEffect(() => {
    const current = active.current;
    const onHide = () => {
      cleanup();
      void endRemote(true);
    };
    window.addEventListener("pagehide", onHide);
    return () => {
      window.removeEventListener("pagehide", onHide);
      current.attempt += 1;
      cleanup();
      void endRemote(true);
    };
  }, [cleanup, endRemote]);

  return {
    phase,
    error,
    muted,
    userSpeaking,
    modelAudioStreaming,
    playbackAudible,
    captions,
    confirmError,
    confirmOnScreen,
    typedError,
    proposeTyped,
    micInfo,
    snapshot,
    metrics,
    bindAudio,
    start,
    stop,
    toggleMute,
    applicationChanged,
    repeatQuestion,
    interrupt,
    paused,
    pause,
    resume,
    holdToTalk,
    toggleHoldToTalk,
    talking,
    talk,
    turns,
  };
}

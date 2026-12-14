"use client";

import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { captionReducer, initialCaptionState } from "./caption-model";
import { InputLevelMonitor } from "./input-level-monitor";
import { PlaybackMonitor, type PlaybackMetricKind } from "./playback-monitor";
import type { MicSettings, Phase, SessionSnapshot, VoiceMode } from "./types";

const API = "/voice-api"; // Next.js rewrite -> Mastra /voice/*
const POLL_MS = 500;
const CAPTION_TICK_MS = 50;

interface Active {
  attempt: number;
  sessionId: string | null;
  token: string | null;
  pc: RTCPeerConnection | null;
  dc: RTCDataChannel | null;
  mic: MediaStream | null;
  monitor: PlaybackMonitor | null;
  level: InputLevelMonitor | null;
  /** VAD silence window from the backend snapshot (for the level window). */
  vadSilenceMs: number;
  poll: ReturnType<typeof setInterval> | null;
  tick: ReturnType<typeof setInterval> | null;
}

export interface StartOptions {
  mode: VoiceMode;
  /** Browser automatic gain control (echo cancellation and noise suppression stay on). */
  autoGainControl: boolean;
}

/** Audio after release that still belongs to the utterance (in flight / trailing syllable). */
const PTT_TAIL_MS = 250;

export interface LocalMetric {
  kind: PlaybackMetricKind;
  valueMs: number;
  at: number;
}

export function useVoiceSession() {
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [muted, setMuted] = useState(false);
  const [userSpeaking, setUserSpeaking] = useState(false);
  const [modelAudioStreaming, setModelAudioStreaming] = useState(false);
  const [playbackAudible, setPlaybackAudible] = useState(false);
  const [captions, dispatchCaption] = useReducer(captionReducer, initialCaptionState);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<SessionSnapshot | null>(null);
  const [metrics, setMetrics] = useState<LocalMetric[]>([]);
  const [mode, setMode] = useState<VoiceMode>("hands_free");
  const [micSettings, setMicSettings] = useState<MicSettings | null>(null);
  const [talking, setTalking] = useState<"idle" | "pressing" | "talking" | "releasing">("idle");
  const pttSeq = useRef(0);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  /** Callback ref for the remote-audio element (keeps refs out of render output). */
  const bindAudio = useCallback((el: HTMLAudioElement | null) => {
    audioRef.current = el;
  }, []);
  const active = useRef<Active>({
    attempt: 0, sessionId: null, token: null, pc: null, dc: null, mic: null, monitor: null, level: null, vadSilenceMs: 700, poll: null, tick: null,
  });

  const headers = () => ({ "x-voice-session-token": active.current.token ?? "" });

  const fetchState = useCallback(async () => {
    const { sessionId, token } = active.current;
    if (!sessionId || !token) return;
    try {
      const res = await fetch(`${API}/sessions/${sessionId}/state`, { headers: { "x-voice-session-token": token }, cache: "no-store" });
      if (res.ok) {
        const snap = (await res.json()) as SessionSnapshot;
        if (snap.session.input?.vadSilenceMs) active.current.vadSilenceMs = snap.session.input.vadSilenceMs;
        setSnapshot(snap);
      }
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
    const itemId = typeof ev.item_id === "string" ? ev.item_id : null;
    switch (ev.type) {
      case "input_audio_buffer.speech_started":
        setUserSpeaking(true);
        active.current.monitor?.markUserSpeechStarted();
        if (itemId) active.current.level?.segmentStarted(itemId);
        break;
      case "input_audio_buffer.speech_stopped": {
        setUserSpeaking(false);
        active.current.monitor?.markSpeechStopped();
        const a = active.current;
        const levelDb = itemId ? a.level?.segmentStopped(itemId, a.vadSilenceMs) : null;
        // One number per speech segment for the server's distance heuristic (no audio).
        if (itemId && typeof levelDb === "number" && a.sessionId && a.token) {
          void fetch(`${API}/sessions/${a.sessionId}/input-level`, {
            method: "POST",
            headers: { "x-voice-session-token": a.token, "Content-Type": "application/json" },
            body: JSON.stringify({ itemId, levelDb }),
          }).catch(() => undefined);
        }
        break;
      }
      case "output_audio_buffer.started":
        setModelAudioStreaming(true);
        break;
      case "output_audio_buffer.stopped":
        setModelAudioStreaming(false);
        break;
      case "output_audio_buffer.cleared":
        setModelAudioStreaming(false);
        break;
      case "error": {
        const err = ev.error as { code?: string; type?: string } | undefined;
        setError(`PROVIDER_${String(err?.code ?? err?.type ?? "ERROR").toUpperCase()}`);
        break;
      }
    }
  }, []);

  const cleanup = useCallback(() => {
    const a = active.current;
    if (a.poll) clearInterval(a.poll);
    if (a.tick) clearInterval(a.tick);
    a.monitor?.stop();
    a.level?.stop();
    try {
      a.dc?.close();
    } catch {
      /* already closed */
    }
    a.pc?.getSenders().forEach((s) => s.track?.stop());
    a.pc?.close();
    a.mic?.getTracks().forEach((t) => t.stop());
    if (audioRef.current) audioRef.current.srcObject = null;
    Object.assign(a, { pc: null, dc: null, mic: null, monitor: null, level: null, poll: null, tick: null });
    dispatchCaption({ type: "audible", audible: false });
    setUserSpeaking(false);
    setModelAudioStreaming(false);
    setPlaybackAudible(false);
  }, []);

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

  const start = useCallback(async (options: StartOptions = { mode: "hands_free", autoGainControl: true }) => {
    const attempt = ++active.current.attempt;
    const stale = () => attempt !== active.current.attempt;
    setError(null);
    setConfirmError(null);
    dispatchCaption({ type: "reset" });
    setMetrics([]);
    setSnapshot(null);
    setMuted(false);
    setMode(options.mode);
    setTalking("idle");
    setMicSettings(null);

    setPhase("requesting_mic");
    let mic: MediaStream;
    try {
      mic = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: options.autoGainControl },
      });
    } catch (err) {
      const name = err instanceof DOMException ? err.name : "";
      setError(name === "NotAllowedError" ? "MIC_PERMISSION_DENIED" : name === "NotFoundError" ? "NO_MICROPHONE" : "MIC_UNAVAILABLE");
      setPhase("error");
      return;
    }
    if (stale()) return mic.getTracks().forEach((t) => t.stop());
    active.current.mic = mic;
    // What the browser actually applied (constraints are requests, not guarantees).
    const settings = mic.getAudioTracks()[0]?.getSettings() ?? {};
    setMicSettings({
      echoCancellation: typeof settings.echoCancellation === "boolean" ? settings.echoCancellation : null,
      noiseSuppression: typeof settings.noiseSuppression === "boolean" ? settings.noiseSuppression : null,
      autoGainControl: typeof settings.autoGainControl === "boolean" ? settings.autoGainControl : null,
      sampleRate: typeof settings.sampleRate === "number" ? settings.sampleRate : null,
      channelCount: typeof settings.channelCount === "number" ? settings.channelCount : null,
    });
    // Push-to-talk: the microphone is only live while the button is held.
    if (options.mode === "push_to_talk") mic.getAudioTracks().forEach((t) => (t.enabled = false));
    else {
      try {
        active.current.level = new InputLevelMonitor(mic);
      } catch {
        active.current.level = null; // heuristic unavailable; the gate works without it
      }
    }

    setPhase("connecting");
    try {
      const created = await fetch(`${API}/sessions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: options.mode }),
      });
      const body = (await created.json()) as { sessionId?: string; sessionToken?: string; error?: string };
      if (!created.ok || !body.sessionId || !body.sessionToken) return void (await fail(body.error ?? "SESSION_CREATE_FAILED"));
      if (stale()) return;
      active.current.sessionId = body.sessionId;
      active.current.token = body.sessionToken;
      active.current.poll = setInterval(() => void fetchState(), POLL_MS);
      active.current.tick = setInterval(() => dispatchCaption({ type: "tick", dtMs: CAPTION_TICK_MS }), CAPTION_TICK_MS);

      const pc = new RTCPeerConnection();
      active.current.pc = pc;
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
            void fetch(`${API}/sessions/${active.current.sessionId}/client-metrics`, {
              method: "POST",
              headers: { ...headers(), "Content-Type": "application/json" },
              body: JSON.stringify({ kind, valueMs: rounded }),
            }).catch(() => undefined);
          },
          (audible) => {
            setPlaybackAudible(audible);
            dispatchCaption({ type: "audible", audible });
          },
        );
      };
      pc.onconnectionstatechange = () => {
        if (stale()) return;
        if (pc.connectionState === "connected") setPhase("connected");
        if (pc.connectionState === "failed") void fail("WEBRTC_FAILED");
        if (pc.connectionState === "disconnected") setError("WEBRTC_DISCONNECTED");
      };
      for (const track of mic.getAudioTracks()) pc.addTrack(track, mic);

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
  }, [fail, fetchState, onServerEvent]);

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

  const ptt = useCallback(async (action: "start" | "stop") => {
    const { sessionId, token } = active.current;
    if (!sessionId || !token) return false;
    try {
      const res = await fetch(`${API}/sessions/${sessionId}/ptt`, {
        method: "POST",
        headers: { "x-voice-session-token": token, "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      return res.ok;
    } catch {
      return false;
    }
  }, []);

  /**
   * Push-to-talk press: the server cuts the assistant off and clears the
   * input buffer FIRST, then the mic goes live (audio sent before the clear
   * would be discarded).
   */
  const pressToTalk = useCallback(async () => {
    if (mode !== "push_to_talk" || phase !== "connected") return;
    const seq = ++pttSeq.current;
    setTalking("pressing");
    active.current.monitor?.markUserSpeechStarted(); // barge-in latency starts at the press
    const ok = await ptt("start");
    if (seq !== pttSeq.current) return; // released meanwhile
    if (!ok) {
      setTalking("idle");
      setError("PTT_FAILED");
      return;
    }
    active.current.mic?.getAudioTracks().forEach((t) => (t.enabled = true));
    setTalking("talking");
  }, [mode, phase, ptt]);

  /** Release: keep the mic open briefly for the trailing syllable, then mute and commit. */
  const releaseToTalk = useCallback(async () => {
    if (mode !== "push_to_talk") return;
    const seq = ++pttSeq.current;
    setTalking("releasing");
    await new Promise((r) => setTimeout(r, PTT_TAIL_MS));
    active.current.mic?.getAudioTracks().forEach((t) => (t.enabled = false));
    active.current.monitor?.markSpeechStopped();
    await ptt("stop");
    if (seq === pttSeq.current) setTalking("idle");
  }, [mode, ptt]);

  const toggleMute = useCallback(() => {
    const tracks = active.current.mic?.getAudioTracks() ?? [];
    const next = !muted;
    tracks.forEach((t) => (t.enabled = !next));
    setMuted(next);
  }, [muted]);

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
    snapshot,
    metrics,
    mode,
    micSettings,
    talking,
    pressToTalk,
    releaseToTalk,
    bindAudio,
    start,
    stop,
    toggleMute,
  };
}

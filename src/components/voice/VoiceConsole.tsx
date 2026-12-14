"use client";

import { useState } from "react";
import { assistantLabel, displayedText, type Caption, type CaptionState } from "./caption-model";
import type { FieldView, InputTurnView, MicSettings, SessionSnapshot, VoiceMode } from "./types";
import { useVoiceSession, type LocalMetric } from "./use-voice-session";

const PHASE_LABEL: Record<string, string> = {
  idle: "Not started",
  requesting_mic: "Requesting microphone…",
  connecting: "Connecting…",
  connected: "Connected",
  ending: "Ending…",
  ended: "Ended",
  error: "Error",
};

export function VoiceConsole() {
  const { bindAudio, ...v } = useVoiceSession();
  const busy = v.phase === "requesting_mic" || v.phase === "connecting" || v.phase === "ending";
  const live = v.phase === "connected" || v.phase === "connecting";
  const [mode, setMode] = useState<VoiceMode>("hands_free");
  const [agc, setAgc] = useState(true);
  const ptt = v.mode === "push_to_talk";
  const rejectedInARow = v.snapshot?.session.input?.rejectedInARow ?? 0;

  return (
    <div className="grid">
      <div className="stack">
        <section className="card">
          <h2>Conversation</h2>
          {!live && (
            <fieldset className="modes" disabled={busy}>
              <legend>Voice mode</legend>
              <label>
                <input type="radio" name="mode" checked={mode === "hands_free"} onChange={() => setMode("hands_free")} /> Hands-free conversation
              </label>
              <label>
                <input type="radio" name="mode" checked={mode === "push_to_talk"} onChange={() => setMode("push_to_talk")} /> Push-to-talk (noisy
                rooms: the mic is only live while you hold the button)
              </label>
              <label className="note">
                <input type="checkbox" checked={agc} onChange={(e) => setAgc(e.target.checked)} /> Browser automatic gain control (echo
                cancellation and noise suppression always on)
              </label>
            </fieldset>
          )}
          <div className="controls">
            {!live ? (
              <button className="primary" onClick={() => void v.start({ mode, autoGainControl: agc })} disabled={busy}>
                Start conversation
              </button>
            ) : (
              <button className="danger" onClick={() => void v.stop()} disabled={v.phase === "ending"}>
                End conversation
              </button>
            )}
            {live && ptt ? (
              <button
                className={`ptt${v.talking === "talking" ? " talking" : ""}`}
                disabled={v.phase !== "connected"}
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId);
                  void v.pressToTalk();
                }}
                onPointerUp={() => void v.releaseToTalk()}
                onPointerCancel={() => void v.releaseToTalk()}
                onKeyDown={(e) => {
                  if ((e.key === " " || e.key === "Enter") && !e.repeat) {
                    e.preventDefault();
                    void v.pressToTalk();
                  }
                }}
                onKeyUp={(e) => {
                  if (e.key === " " || e.key === "Enter") {
                    e.preventDefault();
                    void v.releaseToTalk();
                  }
                }}
              >
                {v.talking === "talking" ? "Talking… release to send" : v.talking === "pressing" ? "Opening mic…" : v.talking === "releasing" ? "Sending…" : "Hold to talk"}
              </button>
            ) : (
              <button onClick={v.toggleMute} disabled={v.phase !== "connected"}>
                {v.muted ? "Unmute mic" : "Mute mic"}
              </button>
            )}
          </div>
          <div className="chips" aria-live="polite">
            <span className={`chip ${v.phase === "connected" ? "ok" : v.phase === "error" ? "bad" : busy ? "warn" : ""}`}>
              Connection: {PHASE_LABEL[v.phase]}
            </span>
            <span className={`chip ${v.phase === "connected" ? (v.muted ? "warn" : "on") : ""}`}>
              Mic: {v.phase !== "connected" ? "off" : ptt ? (v.talking === "talking" ? "live (held)" : "closed until you hold") : v.muted ? "muted" : "live"}
            </span>
            {!ptt && <span className={`chip ${v.userSpeaking ? "on" : ""}`}>{v.userSpeaking ? "Speech detected" : "Listening"}</span>}
            <span className="chip">Mode: {ptt ? "push-to-talk" : "hands-free"}</span>
            <span className={`chip ${v.playbackAudible ? "on" : ""}`} title="Measured from actual browser audio output">
              Assistant audio: {v.playbackAudible ? "audible" : "silent"}
            </span>
            <span className={`chip ${v.snapshot?.session.sidebandStatus === "open" ? "ok" : ""}`} title="Server-side control connection">
              Agent control: {v.snapshot?.session.sidebandStatus ?? "—"}
            </span>
          </div>
          {!ptt && rejectedInARow >= 3 && v.phase === "connected" && (
            <div className="hint">
              Background sound is being ignored ({rejectedInARow} in a row). In a noisy room, end the conversation and restart in push-to-talk mode.
            </div>
          )}
          {v.error && <div className="error">Error: {v.error}</div>}
          {/* Remote assistant audio. */}
          <audio ref={bindAudio} autoPlay />
        </section>

        <Captions state={v.captions} inputTurns={v.snapshot?.inputTurns ?? []} />
      </div>

      <div className="stack">
        <section className="card">
          <h2>Application (live backend state)</h2>
          {v.snapshot?.application ? (
            <>
              {v.snapshot.application.fields.map((f) => (
                <FieldCard
                  key={f.fieldId}
                  field={f}
                  canConfirm={v.phase === "connected"}
                  onConfirm={(proposalId) => void v.confirmOnScreen(proposalId, v.snapshot!.application!.version)}
                />
              ))}
              {v.confirmError && <div className="error">On-screen confirmation rejected: {v.confirmError}</div>}
              <div className="note">
                State version {v.snapshot.application.version} · application {v.snapshot.session.applicationId.slice(0, 20)}…
              </div>
            </>
          ) : (
            <div className="empty">Start a conversation to create a synthetic application.</div>
          )}
        </section>

        <section className="card">
          <h2>Measurements</h2>
          <Measurements snapshot={v.snapshot} local={v.metrics} />
        </section>

        <section className="card">
          <h2>Technical events</h2>
          <MicPanel settings={v.micSettings} />
          <TechPanel snapshot={v.snapshot} />
        </section>
      </div>
    </div>
  );
}

function Captions({ state, inputTurns }: { state: CaptionState; inputTurns: InputTurnView[] }) {
  const [raw, setRaw] = useState(false);
  const visible = state.captions.filter((c) => c.role === "user" || raw || c.phase !== "queued");
  return (
    <section className="card">
      <h2>Transcript</h2>
      <p className="note" style={{ marginTop: 0 }}>
        Captions are for display only; the form comes from backend state. Assistant captions follow actual audio playback at an estimated
        speaking rate (not word-exact).
      </p>
      <div className="transcript">
        {visible.length === 0 && <div className="empty">No conversation yet.</div>}
        {visible.map((c) => (
          <CaptionRow key={c.key} caption={c} raw={raw} gate={c.role === "user" ? inputTurns.find((t) => t.itemId === c.itemId) : undefined} />
        ))}
      </div>
      <label className="note" style={{ display: "block", marginTop: 10 }}>
        <input type="checkbox" checked={raw} onChange={(e) => setRaw(e.target.checked)} /> Developer: show raw generated text (may include words
        that were never played)
      </label>
    </section>
  );
}

const REJECT_LABEL: Record<string, string> = {
  empty: "no words",
  filler_only: "only a filler sound",
  unexpected_script: "unexpected script",
  low_confidence: "unclear speech",
  low_confidence_short: "unclear short sound",
  transcript_unavailable: "no transcript",
  too_short: "too short",
  no_commit: "not completed",
  superseded_press: "replaced by a new press",
  babble: "babble-like sounds",
  distant_voice: "quieter voice, likely someone else in the room",
};

function CaptionRow({ caption: c, raw, gate }: { caption: Caption; raw: boolean; gate?: InputTurnView }) {
  if (c.role === "user") {
    const flags = c.quality?.uncertain ? c.quality.reasons : [];
    const ignored = gate?.state === "rejected";
    return (
      <div className={`msg user${ignored ? " ignored" : ""}`}>
        <small>
          {ignored ? "Ignored audio" : "You"}
          {ignored && <span className="flag"> · not answered, removed from the assistant&apos;s context ({REJECT_LABEL[gate.reason ?? ""] ?? gate.reason})</span>}
          {c.status === "pending" ? " · …" : c.status === "partial" ? " · transcribing" : c.status === "failed" ? " · transcription failed" : ""}
          {flags.length > 0 && <span className="flag"> · uncertain transcription ({flags.join(", ").replaceAll("_", " ")})</span>}
        </small>
        {c.text || (c.status === "failed" ? "(not available)" : "…")}
      </div>
    );
  }
  const shown = displayedText(c);
  return (
    <div className={`msg assistant${c.phase === "interrupted" ? " interrupted" : ""}`}>
      <small>Assistant · {assistantLabel(c)}</small>
      {shown}
      {c.phase === "interrupted" && <span className="note"> —</span>}
      {raw && c.received !== shown && (
        <div className="raw">
          <small>generated text ({c.transcriptDone ? "complete" : "streaming"}):</small> {c.received}
        </div>
      )}
    </div>
  );
}

function FieldCard({ field, canConfirm, onConfirm }: { field: FieldView; canConfirm: boolean; onConfirm: (proposalId: string) => void }) {
  const presentation = field.proposed?.presentation;
  return (
    <div className="field">
      <div className="field-head">
        <div>
          <strong>{field.label}</strong> <code>{field.fieldId}</code>
        </div>
        <span className={`badge ${field.status}`}>{field.status}</span>
      </div>
      <dl className="vals">
        <dt>Proposed</dt>
        <dd>
          {field.proposed ? (
            <>
              {field.proposed.value}{" "}
              <span className="note">
                ({presentation === "delivered" ? "read back to user" : presentation === "interrupted" ? "read-back interrupted" : "not yet read back"})
              </span>
            </>
          ) : (
            "—"
          )}
        </dd>
        <dt>Confirmed</dt>
        <dd>{field.confirmed ? `${field.confirmed.value} (v${field.confirmed.confirmedVersion})` : "—"}</dd>
      </dl>
      {field.proposed && (
        <div className="controls" style={{ marginTop: 10 }}>
          <button onClick={() => onConfirm(field.proposed!.proposalId)} disabled={!canConfirm}>
            Confirm “{field.proposed.value}” on screen
          </button>
          <span className="note" style={{ marginTop: 0 }}>Only if this value is correct.</span>
        </div>
      )}
    </div>
  );
}

function median(xs: number[]) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2);
}

function Measurements({ snapshot, local }: { snapshot: SessionSnapshot | null; local: LocalMetric[] }) {
  const first = local.filter((m) => m.kind === "first_audible_after_speech_stopped").map((m) => m.valueMs);
  const interrupt = local.filter((m) => m.kind === "interruption_to_silence").map((m) => m.valueMs);
  const serverAudio = (snapshot?.timeline ?? []).filter((t) => t.kind === "model_audio_started" && t.sinceSpeechStoppedMs !== undefined).map((t) => t.sinceSpeechStoppedMs!);
  const tools = (snapshot?.executionEvents ?? []).map((e) => e.durationMs);
  const fmt = (xs: number[]) => (xs.length ? `median ${median(xs)} ms · last ${xs[xs.length - 1]} ms · n=${xs.length}` : "no samples");
  return (
    <>
      <div className="kv">
        <span>Browser: speech_stopped → first audible playback</span>
        <span>{fmt(first)}</span>
        <span>Browser: barge-in → assistant audio silent</span>
        <span>{fmt(interrupt)}</span>
        <span>Backend: speech_stopped → model audio stream started</span>
        <span>{fmt(serverAudio)}</span>
        <span>Backend: tool execution</span>
        <span>{fmt(tools)}</span>
      </div>
      <p className="note">
        Browser rows measure actual audio output via WebAudio. Backend rows are sideband event receipt times (model events, not playback). speech_stopped
        arrives after the VAD silence window, so true end-of-speech latency is longer. Observed values only; small samples.
      </p>
    </>
  );
}

function TechPanel({ snapshot }: { snapshot: SessionSnapshot | null }) {
  if (!snapshot) return <div className="empty">No session.</div>;
  const s = snapshot.session;
  const short = (x?: string | null) => (x ? (x.length > 14 ? `${x.slice(0, 14)}…` : x) : "—");
  return (
    <div className="stack">
      <div className="kv">
        <span>Session</span>
        <span>{short(s.sessionId)}</span>
        <span>Status</span>
        <span>
          {s.status}
          {s.endReason ? ` (${s.endReason})` : ""}
        </span>
        <span>Model / voice / turn detection</span>
        <span>
          {s.model} / {s.voice} / {s.turnDetection}
        </span>
        <span>Input gate / barge-in</span>
        <span>
          {s.input ? `${s.input.gate ? "on" : "off (VAD drives responses)"} / ${s.input.bargeIn}` : "—"}
        </span>
        <span>Noise reduction / VAD</span>
        <span>
          {s.input
            ? `${s.input.noiseReduction} / ${s.input.vadThreshold === null ? "—" : `threshold ${s.input.vadThreshold}, silence ${s.input.vadSilenceMs} ms, prefix ${s.input.vadPrefixMs} ms`}`
            : "—"}
        </span>
        <span>Distance heuristic</span>
        <span>
          {s.input?.levelGateDb ? `ignore speech > ${s.input.levelGateDb} dB quieter than your accepted turns` : "off"}
          {snapshot.inputTurns.some((t) => t.levelDb !== null)
            ? ` · last levels ${snapshot.inputTurns
                .filter((t) => t.levelDb !== null)
                .slice(-4)
                .map((t) => `${t.levelDb} dB${t.state === "rejected" ? "✗" : ""}`)
                .join(", ")}`
            : ""}
        </span>
        <span>User turns accepted / ignored</span>
        <span>
          {snapshot.inputTurns.filter((t) => t.state === "accepted").length} / {snapshot.inputTurns.filter((t) => t.state === "rejected").length}
        </span>
      </div>
      <div>
        <div className="note" style={{ marginTop: 0 }}>Tool executions (shared executor)</div>
        <div className="scroll">
          <table className="mini">
            <thead>
              <tr>
                <th>tool</th>
                <th>outcome</th>
                <th>code</th>
                <th>turn</th>
                <th>response</th>
                <th>call</th>
                <th>v</th>
                <th>ms</th>
              </tr>
            </thead>
            <tbody>
              {snapshot.executionEvents
                .slice()
                .reverse()
                .map((e) => (
                  <tr key={e.eventId}>
                    <td>{e.toolName}</td>
                    <td>{e.outcome}</td>
                    <td>{e.code ?? "—"}</td>
                    <td>{e.turnId}</td>
                    <td>{short(e.responseId)}</td>
                    <td>{short(e.toolCallId)}</td>
                    <td>
                      {e.versionBefore}→{e.versionAfter}
                    </td>
                    <td>{e.durationMs}</td>
                  </tr>
                ))}
            </tbody>
          </table>
          {snapshot.executionEvents.length === 0 && <div className="empty">No tool calls yet.</div>}
        </div>
      </div>
      <details>
        <summary>Backend event timeline ({snapshot.timeline.length})</summary>
        <div className="scroll">
          <table className="mini">
            <tbody>
              {snapshot.timeline
                .slice()
                .reverse()
                .map((t) => (
                  <tr key={t.seq}>
                    <td>+{t.atMs}ms</td>
                    <td>{t.kind}</td>
                    <td>{[t.status, t.reason, t.code, t.toolName].filter(Boolean).join(" ") || ""}</td>
                    <td>{short(t.responseId)}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}

function MicPanel({ settings }: { settings: MicSettings | null }) {
  if (!settings) return null;
  const b = (x: boolean | null) => (x === null ? "not reported" : x ? "on" : "off");
  return (
    <div className="kv" style={{ marginBottom: 10 }} title="MediaStreamTrack.getSettings(): what the browser actually applied">
      <span>Mic (browser-reported)</span>
      <span>
        echo cancellation {b(settings.echoCancellation)} · noise suppression {b(settings.noiseSuppression)} · auto gain {b(settings.autoGainControl)}
        {settings.sampleRate ? ` · ${settings.sampleRate} Hz` : ""}
        {settings.channelCount ? ` · ${settings.channelCount} ch` : ""}
      </span>
    </div>
  );
}

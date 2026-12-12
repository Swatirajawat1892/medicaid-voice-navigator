"use client";

import type { FieldView, SessionSnapshot } from "./types";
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

  return (
    <div className="grid">
      <div className="stack">
        <section className="card">
          <h2>Conversation</h2>
          <div className="controls">
            {!live ? (
              <button className="primary" onClick={() => void v.start()} disabled={busy}>
                Start conversation
              </button>
            ) : (
              <button className="danger" onClick={() => void v.stop()} disabled={v.phase === "ending"}>
                End conversation
              </button>
            )}
            <button onClick={v.toggleMute} disabled={v.phase !== "connected"}>
              {v.muted ? "Unmute mic" : "Mute mic"}
            </button>
          </div>
          <div className="chips" aria-live="polite">
            <span className={`chip ${v.phase === "connected" ? "ok" : v.phase === "error" ? "bad" : busy ? "warn" : ""}`}>
              Connection: {PHASE_LABEL[v.phase]}
            </span>
            <span className={`chip ${v.phase === "connected" ? (v.muted ? "warn" : "on") : ""}`}>
              Mic: {v.phase !== "connected" ? "off" : v.muted ? "muted" : "live"}
            </span>
            <span className={`chip ${v.userSpeaking ? "on" : ""}`}>{v.userSpeaking ? "You are speaking" : "Listening"}</span>
            <span className={`chip ${v.playbackAudible ? "on" : ""}`} title="Measured from actual browser audio output">
              Assistant audio: {v.playbackAudible ? "audible" : "silent"}
            </span>
            <span className={`chip ${v.snapshot?.session.sidebandStatus === "open" ? "ok" : ""}`} title="Server-side control connection">
              Agent control: {v.snapshot?.session.sidebandStatus ?? "—"}
            </span>
          </div>
          {v.error && <div className="error">Error: {v.error}</div>}
          {/* Remote assistant audio. */}
          <audio ref={bindAudio} autoPlay />
        </section>

        <section className="card">
          <h2>Transcript</h2>
          <p className="note" style={{ marginTop: 0 }}>
            Captions from the voice provider, for display only. The form on the right comes from backend state, not from these captions.
          </p>
          <div className="transcript">
            {v.transcript.length === 0 && <div className="empty">No conversation yet.</div>}
            {v.transcript.map((t) => (
              <div key={t.id} className={`msg ${t.role}`}>
                <small>
                  {t.role === "user" ? "You" : "Assistant"}
                  {t.interrupted ? " · interrupted" : ""}
                  {!t.final ? " · …" : ""}
                </small>
                {t.text}
              </div>
            ))}
          </div>
        </section>
      </div>

      <div className="stack">
        <section className="card">
          <h2>Application (live backend state)</h2>
          {v.snapshot?.application ? (
            <>
              {v.snapshot.application.fields.map((f) => (
                <FieldCard key={f.fieldId} field={f} />
              ))}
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
          <TechPanel snapshot={v.snapshot} />
        </section>
      </div>
    </div>
  );
}

function FieldCard({ field }: { field: FieldView }) {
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
        <span>Model / voice / VAD</span>
        <span>
          {s.model} / {s.voice} / {s.turnDetection}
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

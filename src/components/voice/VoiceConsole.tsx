"use client";

import { useState } from "react";
import { assistantLabel, displayedText, userCaptionView, type Caption, type CaptionState } from "./caption-model";
import type { FieldView, InputTurnView, SessionSnapshot } from "./types";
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

        <Captions state={v.captions} turns={v.snapshot?.inputTurns ?? []} />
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
                  onType={(value) => void v.proposeTyped(value, v.snapshot!.application!.version)}
                />
              ))}
              {v.confirmError && <div className="error">On-screen confirmation rejected: {v.confirmError}</div>}
              {v.typedError && <div className="error">Typed value not recorded: {v.typedError}</div>}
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
          <TechPanel snapshot={v.snapshot} micInfo={v.micInfo} />
        </section>
      </div>
    </div>
  );
}

function Captions({ state, turns }: { state: CaptionState; turns: InputTurnView[] }) {
  const [raw, setRaw] = useState(false);
  const byItem = new Map(turns.map((t) => [t.itemId, t]));
  const visible = state.captions.filter((c) =>
    c.role === "user" ? userCaptionView(c, byItem.get(c.itemId)?.decision, byItem.get(c.itemId)?.reason, raw).visible : raw || c.phase !== "queued",
  );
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
          <CaptionRow key={c.key} caption={c} raw={raw} turn={c.role === "user" ? byItem.get(c.itemId) : undefined} />
        ))}
      </div>
      <label className="note" style={{ display: "block", marginTop: 10 }}>
        <input type="checkbox" checked={raw} onChange={(e) => setRaw(e.target.checked)} /> Developer: show raw generated text (may include words
        that were never played) and ignored audio candidates (synthetic testing only)
      </label>
    </section>
  );
}

function CaptionRow({ caption: c, raw, turn }: { caption: Caption; raw: boolean; turn?: InputTurnView | undefined }) {
  if (c.role === "user") {
    const flags = c.quality?.uncertain ? c.quality.reasons : [];
    const view = userCaptionView(c, turn?.decision, turn?.reason, raw);
    return (
      <div className={`msg user${view.candidate ? " candidate" : ""}`}>
        <small>
          {view.label}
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

function FieldCard({
  field,
  canConfirm,
  onConfirm,
  onType,
}: {
  field: FieldView;
  canConfirm: boolean;
  onConfirm: (proposalId: string) => void;
  onType: (value: string) => void;
}) {
  const presentation = field.proposed?.presentation;
  const [typed, setTyped] = useState("");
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
              {field.proposed.evidence && (
                <span className="note" style={{ display: "block", marginTop: 2 }}>
                  from {field.proposed.evidence.source}
                  {field.proposed.evidence.spelled ? ` · spelled ${field.proposed.evidence.spelled.split("").join("-")}` : ""}
                  {field.proposed.evidence.spoken && field.proposed.evidence.source === "spelled" && field.proposed.evidence.spoken !== field.proposed.value
                    ? ` · heard "${field.proposed.evidence.spoken}"`
                    : ""}
                </span>
              )}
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
      {field.status !== "confirmed" && (
        <form
          className="controls"
          style={{ marginTop: 10 }}
          onSubmit={(e) => {
            e.preventDefault();
            if (typed.trim()) onType(typed.trim());
            setTyped("");
          }}
        >
          <input
            aria-label={`Type ${field.label}`}
            placeholder={`Or type the ${field.label.toLowerCase()}`}
            value={typed}
            maxLength={50}
            onChange={(e) => setTyped(e.target.value)}
            disabled={!canConfirm}
          />
          <button type="submit" disabled={!canConfirm || !typed.trim()}>
            Use typed value
          </button>
          <span className="note" style={{ marginTop: 0 }}>Synthetic names only. Still needs confirmation.</span>
        </form>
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

function TechPanel({ snapshot, micInfo }: { snapshot: SessionSnapshot | null; micInfo: ({ label: string } & Record<string, unknown>) | null }) {
  if (!snapshot) return <div className="empty">No session.</div>;
  const s = snapshot.session;
  const a = s.audio;
  const ca = s.clientAudio;
  const onOff = (b: boolean | null | undefined) => (b === null || b === undefined ? "?" : b ? "on" : "off");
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
        <span>App build</span>
        <span>{s.appBuild}</span>
        {a && (
          <>
            <span>Input gate / mode</span>
            <span>
              {a.inputGate} / {a.inputMode} · transcript wait {a.transcriptWaitMs} ms
            </span>
            <span>Transcription</span>
            <span>
              {a.transcriptionModel} · prompt {a.transcriptionPrompt}
            </span>
            <span>VAD (requested)</span>
            <span>
              threshold {a.vadThreshold ?? "—"} · silence {a.vadSilenceMs ?? "—"} ms · prefix {a.vadPrefixPaddingMs ?? "—"} ms
            </span>
            <span>Noise reduction</span>
            <span>{a.noiseReduction}</span>
          </>
        )}
        <span>Provider-reported input</span>
        <span className="mono">{s.providerAudio ? JSON.stringify(s.providerAudio) : "—"}</span>
        <span>Mic (applied by browser)</span>
        <span>
          {ca
            ? `echo ${onOff(ca.settings.echoCancellation)} · noise supp. ${onOff(ca.settings.noiseSuppression)} · AGC ${onOff(ca.settings.autoGainControl)} (requested ${onOff(ca.requested.autoGainControl)}) · ${ca.settings.sampleRate ?? "?"} Hz · ${ca.settings.channelCount ?? "?"} ch`
            : "not reported yet"}
        </span>
        <span>Mic tracks / peer connections</span>
        <span>{ca ? `${ca.liveAudioTracks} live of ${ca.audioTracks} · ${ca.peerConnections} open peer connection(s)` : "—"}</span>
        <span>Microphone device</span>
        <span title="Shown in this browser only; never sent to the server">{micInfo?.label || "—"}</span>
      </div>
      <div>
        <div className="note" style={{ marginTop: 0 }}>Input turns (server input gate, metadata only)</div>
        <div className="scroll">
          <table className="mini">
            <thead>
              <tr>
                <th>turn</th>
                <th>item</th>
                <th>speech ms</th>
                <th>min p</th>
                <th>transcript</th>
                <th>decision</th>
                <th>reason</th>
                <th>response</th>
                <th>context item</th>
              </tr>
            </thead>
            <tbody>
              {(snapshot.inputTurns ?? [])
                .slice()
                .reverse()
                .map((t) => (
                  <tr key={t.itemId} className={`decision-${t.decision}`}>
                    <td>{t.turnId}</td>
                    <td>{short(t.itemId)}</td>
                    <td>{t.speechMs ?? "—"}</td>
                    <td>{t.minTokenProb ?? "—"}</td>
                    <td>
                      {t.transcriptStatus}
                      {t.transcriptLatencyMs !== null ? ` +${t.transcriptLatencyMs}ms` : ""}
                    </td>
                    <td>{t.decision}</td>
                    <td>{[t.reason, t.interruptedAssistant ? "interrupted assistant" : ""].filter(Boolean).join(" · ") || "—"}</td>
                    <td>{short(t.responseId)}</td>
                    <td>
                      {t.itemState}
                      {t.textReplace && t.textReplace !== "none" ? ` · text ${t.textReplace}` : ""}
                      {t.forcedPropose ? " · forced propose" : ""}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
          {(snapshot.inputTurns ?? []).length === 0 && <div className="empty">No user audio turns yet.</div>}
        </div>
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
                <th>evidence</th>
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
                    <td>{e.evidence ?? "—"}</td>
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

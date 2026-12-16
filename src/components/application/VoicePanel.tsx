"use client";

import { useCallback, useEffect, useState } from "react";
import type { FieldView } from "@/core/application/view";
import { assistantLabel, displayedText, userCaptionView } from "../voice/caption-model";
import { openApplicationSession, useVoiceSession } from "../voice/use-voice-session";
import { requestVoiceGrant } from "./server-store";
import type { Application } from "./use-application";

const ERRORS: Record<string, string> = {
  VOICE_ACCESS_DENIED: "Voice could not be started for this application. Please try again.",
  APPLICATIONS_UNAVAILABLE: "Voice can't reach the saved application right now. You can keep answering on screen.",
  SESSION_CREATE_FAILED: "The voice service is not answering. You can keep answering on screen.",
  TOO_MANY_SESSIONS: "Too many voice sessions are open. Please try again in a moment.",
  MIC_PERMISSION_DENIED: "The microphone is blocked. Allow it in the browser and start again.",
  NO_MICROPHONE: "No microphone was found.",
  WEBRTC_DISCONNECTED: "The voice connection is unstable.",
};
/** Saved changes on screen reach the assistant after a short pause, so several quick edits interrupt it once. */
const TELL_VOICE_AFTER_MS = 1_200;

/**
 * Voice mode for the open application. It shows what the conversation is
 * about; every answer shown comes from the page's own saved view. Functional
 * only: the visual design is a separate task.
 */
export function VoicePanel({ app, applicationId, onEdit }: { app: Application; applicationId: string; onEdit: (f: FieldView) => void }) {
  const open = useCallback(async () => openApplicationSession(await requestVoiceGrant(applicationId)), [applicationId]);
  const { bindAudio, ...v } = useVoiceSession(open);
  const [showAll, setShowAll] = useState(false);
  const live = v.phase === "connected";
  const busy = v.phase === "requesting_mic" || v.phase === "connecting" || v.phase === "ending";
  const c = v.snapshot?.conversation ?? null;
  const ended = live && v.snapshot?.session.status === "ended";

  // Voice saved something: show the saved state.
  const { sync } = app;
  const mine = app.view.revision;
  const theirs = c?.revision ?? null;
  useEffect(() => {
    if (theirs !== null && theirs > mine) void sync();
  }, [theirs, mine, sync]);
  // The page saved something: let the assistant know.
  const { applicationChanged, stop } = v;
  useEffect(() => {
    if (!live || theirs === null || mine <= theirs) return;
    const t = setTimeout(() => void applicationChanged(), TELL_VOICE_AFTER_MS);
    return () => clearTimeout(t);
  }, [live, mine, theirs, applicationChanged]);
  // Ended by the server, for example because voice was started in another tab.
  useEffect(() => {
    if (ended) void stop();
  }, [ended, stop]);

  const field = c?.key ? app.fields.get(c.key) : undefined;
  const person = c?.personId ? app.people.get(c.personId) : undefined;
  const state = !live ? (busy ? "Connecting…" : "Off") : v.muted ? "Microphone muted" : v.userSpeaking ? "Hearing you" : v.playbackAudible ? "Assistant is speaking" : "Listening";
  const reason = v.snapshot?.session.endReason;
  const turns = new Map((v.snapshot?.inputTurns ?? []).map((t) => [t.itemId, t]));
  const captions = v.captions.captions.filter((x) => (x.role === "user" ? userCaptionView(x, turns.get(x.itemId)?.decision, turns.get(x.itemId)?.reason, false).visible : x.phase !== "queued"));

  return (
    <section className="voice panel" aria-label="Voice assistant">
      <div className="voice-head">
        <div className="actions">
          {live || busy ? <button type="button" className="danger" disabled={v.phase === "ending"} onClick={() => void v.stop()}>End voice</button> : <button type="button" className="primary" onClick={() => void v.start()}>Start voice</button>}
          {live && <button type="button" aria-pressed={v.muted} onClick={v.toggleMute}>{v.muted ? "Unmute microphone" : "Mute microphone"}</button>}
        </div>
        <p className="voice-state" role="status">Voice: <strong>{state}</strong></p>
        <p className="hint voice-revision">Saved version {app.view.revision}</p>
      </div>
      {v.error && <p className="problem" role="alert">{ERRORS[v.error] ?? "The voice connection stopped. Your saved answers are not affected."}</p>}
      {!live && !busy && !v.error && reason === "replaced" && <p className="notice">Voice was started somewhere else for this application, so it stopped here.</p>}
      {!live && !busy && !v.error && (reason === "expired" || reason === "access_ended") && <p className="notice">The voice session ended. Your saved answers are still here.</p>}
      {!live && !busy && v.phase === "idle" && <p className="hint">You can answer by speaking, on screen, or both. Use made-up information only. Please don&apos;t say Social Security or other ID numbers.</p>}
      {c?.saving === "unclear" && <p className="problem" role="alert">It is not known yet whether the last spoken answer was saved. Checking…</p>}
      {live && c?.delivery === "failed" && <p className="problem" role="alert">The assistant didn&apos;t manage to ask the current question. Press &quot;Repeat the question&quot;, say &quot;ask me again&quot;, or answer it on screen.</p>}
      {live && c && (
        <dl className="voice-now">
          <div><dt>Current question</dt><dd>{c.prompt ?? "No more questions by voice"}</dd></div>
          {person && <div><dt>About</dt><dd>{person.label}{person.name !== null && ` (Person ${person.number})`}</dd></div>}
          {field?.pending && <div><dt>Heard, not confirmed yet</dt><dd><strong>{field.pending.display}</strong>{c.readBack === "delivered" ? " (read back, waiting for your yes)" : ""}</dd></div>}
          {field && field.confirmed !== null && <div><dt>Confirmed answer</dt><dd><strong>{field.confirmed}</strong></dd></div>}
        </dl>
      )}
      {live && c && c.kind !== "done" && (
        <div className="quiet">
          <button type="button" className="link" onClick={() => void v.repeatQuestion()}>Repeat the question</button>
          {field && <button type="button" className="link" onClick={() => onEdit(field)}>Answer this on screen</button>}
        </div>
      )}
      {captions.length > 0 && (
        <div className="voice-transcript">
          <h3>Transcript</h3>
          <ul aria-live="off">
            {captions.slice(showAll ? 0 : -4).map((x) => (
              <li key={x.key} className={x.role}>
                <span className="who">{x.role === "user" ? "You" : "Assistant"}{x.role === "assistant" && x.phase === "interrupted" ? ` (${assistantLabel(x)})` : ""}: </span>
                {x.role === "user" ? x.text || "…" : displayedText(x)}
              </li>
            ))}
          </ul>
          {captions.length > 4 && <button type="button" className="link" onClick={() => setShowAll(!showAll)}>{showAll ? "Show less" : "Show all"}</button>}
          <p className="hint">What was said is shown here only and is not saved. The form shows what was saved.</p>
        </div>
      )}
      <audio ref={bindAudio} autoPlay />
    </section>
  );
}

"use client";

import { useState } from "react";
import type { FieldView } from "@/core/application/view";
import { assistantLabel, displayedText, userCaptionView } from "../voice/caption-model";
import { VoiceOrb } from "../voice/orb/VoiceOrb";
import { voiceStateText } from "../voice/voice-state";
import { Avatar } from "./Avatar";
import { Icon, type IconName, Mark } from "./Icon";
import { messages } from "./messages";
import { QuestionCard, spelled } from "./QuestionCard";
import type { Application } from "./use-application";
import type { ApplicationVoice } from "./use-application-voice";

const ERRORS: Record<string, string> = {
  VOICE_ACCESS_DENIED: "Voice could not be started for this application. Please try again.",
  APPLICATIONS_UNAVAILABLE: "Voice can't reach the saved application right now. You can keep answering on screen.",
  SESSION_CREATE_FAILED: "The voice service is not answering. You can keep answering on screen.",
  TOO_MANY_SESSIONS: "Too many voice sessions are open. Please try again in a moment.",
  MIC_PERMISSION_DENIED: "The microphone is blocked. Allow it in the browser and start again.",
  NO_MICROPHONE: "No microphone was found.",
  WEBRTC_DISCONNECTED: "The voice connection is unstable.",
};
const problemText = (code: string) => ERRORS[code] ?? "The voice connection stopped. Your saved answers are not affected.";

interface Props {
  app: Application;
  voice: ApplicationVoice;
  /** The voice is simulated: say so wherever the state is shown. */
  simulated: boolean;
  /** The form can be seen next to this panel. Then answers are typed there. */
  formVisible: boolean;
  expanded: boolean;
  onExpand: ((expanded: boolean) => void) | null;
  onEdit: (f: FieldView) => void;
  onReview: () => void;
  onType: () => void;
}

/**
 * The conversation: what the assistant is doing, what it asks, and the
 * controls. Shows what the voice server reported; answers come from the page's
 * own view of the application.
 */
export function VoicePanel({ app, voice, simulated, formVisible, expanded, onExpand, onEdit, onReview, onType }: Props) {
  const { session: v, state, live, busy, conversation: c, field } = voice;
  /** The question that is being answered by typing in this panel. */
  const [typing, setTyping] = useState<string | null>(null);
  const text = voiceStateText[state];
  const reason = v.snapshot?.session.endReason;
  const typeAnswer = () => {
    if (!field) onType();
    else if (formVisible) onEdit(field);
    else setTyping(typing === field.key ? null : field.key);
  };
  // Sounds that were no answer but cut the assistant off, several times: suggest the button.
  const noisy = live && !v.holdToTalk && [...Object.values(v.turns), ...(v.snapshot?.inputTurns ?? []).filter((t) => !v.turns[t.itemId])].filter((t) => t.decision === "rejected" && t.interruptedAssistant).length >= 3;

  return (
    <section className="voice" aria-label="Voice assistant" data-state={state}>
      <header className="voice-top">
        <span className="brand"><Mark /><span>Medicaid Voice Navigator</span></span>
        {onExpand && <button type="button" className="plain-button" onClick={() => onExpand(!expanded)}><Icon name={expanded ? "collapse" : "expand"} /><span>{expanded ? "Show the form" : "Full screen"}</span></button>}
      </header>

      <div className="voice-body">
        <VoiceOrb state={state} className={live || busy ? "compact" : ""} />
        {state !== "ready" && (
          <p className="voice-state">
            <strong>{v.holdToTalk && state === "listening" ? "Hold the button to talk" : text.label}</strong>
            {text.hint && !(v.holdToTalk && state === "listening") && <span>{text.hint}</span>}
            {simulated && <span>Simulated</span>}
          </p>
        )}
        <p className="sr-only" role="status">{text.announce}</p>

        {live ? (
          <Question key={c?.key ?? c?.listId ?? c?.kind ?? "none"} app={app} voice={voice} typing={typing !== null && typing === field?.key} onTyped={() => setTyping(null)} onReview={onReview} onEdit={onEdit} />
        ) : (
          <Offline voice={voice} simulated={simulated} reason={reason ?? null} onType={onType} />
        )}

        {c?.saving === "unclear" && <p className="problem" role="alert">It is not known yet whether the last spoken answer was saved. Checking…</p>}
        {live && v.error && <p className="problem" role="alert">{problemText(v.error)}</p>}
        {live && c?.delivery === "failed" && <p className="problem" role="alert">The assistant didn&apos;t manage to ask the current question. Press &quot;Repeat the question&quot;, say &quot;ask me again&quot;, or answer it on screen.</p>}
        {noisy && <p className="notice">There seems to be noise around you. You can switch to holding a button while you talk.</p>}
        <ConfirmOnScreen app={app} fields={voice.toConfirm} onEdit={onEdit} />
        {live && c && c.kind !== "done" && (
          <div className="quiet">
            <button type="button" className="link" disabled={v.paused} onClick={() => void v.repeatQuestion()}>Repeat the question</button>
            {field && c.delivery === "failed" && typing !== field.key && <button type="button" className="link" onClick={typeAnswer}>Answer this on screen</button>}
          </div>
        )}
        <Transcript voice={voice} />
      </div>

      {(live || busy) && <Controls voice={voice} onType={typeAnswer} typing={typing !== null && typing === field?.key} />}
    </section>
  );
}

/** The current question, whom it is about, and the answer that was heard. */
function Question({ app, voice, typing, onTyped, onReview, onEdit }: { app: Application; voice: ApplicationVoice; typing: boolean; onTyped: () => void; onReview: () => void; onEdit: (f: FieldView) => void }) {
  const { conversation: c, field, person, together, state } = voice;
  const [error, setError] = useState<string | null>(null);
  if (!c) return null;
  if (c.kind === "done") return (
    <div className="voice-question">
      <h2>That&apos;s every question I can ask by voice.</h2>
      <p>Skipped questions and the parts done by hand are on the review page.</p>
      <div className="actions"><button type="button" className="primary" onClick={onReview}>Go to review</button></div>
    </div>
  );
  const heard = together.length > 1 ? together : field?.pending ? [field] : [];
  const section = app.view.sections.find((s) => s.sectionId === (field?.sectionId ?? (c.listId ? app.groups.get(c.listId)?.sectionId : undefined)));
  /** One command per answer, in order, each naming the value on screen. Stops at the first one that is refused. */
  const confirm = async () => {
    for (const f of heard) {
      const r = await app.run({ type: "confirm", address: f.address, candidateId: f.pending!.candidateId });
      if (!r.ok) return setError(messages[r.code]);
    }
    setError(null);
  };
  return (
    <div className="voice-question">
      <p className="voice-about">
        {person && <><Avatar person={person} /><strong>{person.label}</strong>{person.name !== null && <span>Person {person.number}</span>}</>}
        {section && <span>{section.shortTitle}</span>}
      </p>
      {typing && field ? (
        <div className="voice-typing"><QuestionCard key={field.key} app={app} field={field} onDone={onTyped} onCancel={onTyped} autoFocus /></div>
      ) : heard.length > 0 ? (
        <>
          <h2 className={heard.length > 1 ? "short" : "asked"}>{heard.length > 1 ? "Are these right?" : (c.prompt ?? field!.question)}</h2>
          <div className="voice-heard">
            <p className="voice-label">Heard, not confirmed yet</p>
            {heard.length === 1 ? (
              <p className="voice-value"><strong>{heard[0]!.pending!.display}</strong>{heard[0]!.spellBack && <span className="spelled">{spelled(heard[0]!.pending!.display)}</span>}</p>
            ) : (
              <dl>{heard.map((f) => <div key={f.key}><dt>{f.question}</dt><dd>{f.pending!.display}</dd></div>)}</dl>
            )}
            {field && field.confirmed !== null && <p className="hint">Your confirmed answer stays “{field.confirmed}” until you confirm this one.</p>}
            {(c.readBack !== null || state === "paused" || state === "muted") && (
              <div className="actions">
                <button type="button" className="primary" disabled={app.busy} onClick={() => void confirm()}>{heard.length > 1 ? "Yes, all of this is right" : "Yes, that's right"}</button>
                <button type="button" onClick={() => onEdit(heard[0]!)}>Change it</button>
              </div>
            )}
            {error && <p className="problem" role="alert">{error}</p>}
          </div>
        </>
      ) : (
        <>
          <h2 className={(c.prompt?.length ?? 0) > 60 ? "long" : ""}>{c.prompt ?? "No more questions by voice"}</h2>
          {field && field.confirmed !== null && <p className="hint">Confirmed answer: <strong>{field.confirmed}</strong></p>}
        </>
      )}
    </div>
  );
}

/** Before, between and after calls. */
function Offline({ voice, simulated, reason, onType }: { voice: ApplicationVoice; simulated: boolean; reason: string | null; onType: () => void }) {
  const { session: v, state, busy } = voice;
  if (busy) return state === "microphone" ? <div className="voice-question"><h2>Please allow the microphone</h2><p>Your browser is asking for it now. It is only used while you are talking with the assistant.</p></div> : null;
  const failed = v.phase === "error";
  const first = v.phase === "idle";
  return (
    <div className="voice-question">
      <h2>{failed ? "Voice isn't connected" : first ? "Talk through your application" : "Your answers are still here"}</h2>
      {failed && v.error && <p className="problem" role="alert">{problemText(v.error)}</p>}
      {!failed && reason === "replaced" && <p className="notice">Voice was started somewhere else for this application, so it stopped here.</p>}
      {!failed && (reason === "expired" || reason === "access_ended") && <p className="notice">The voice session ended. Your saved answers are still here.</p>}
      {first && !simulated && <p>You&apos;ll talk with an AI assistant, one question at a time. You check every answer. Please don&apos;t say Social Security or other ID numbers.</p>}
      {first && simulated && <p>This plays an example conversation. There is no AI, no microphone and no sound. The form and its rules are real, so you can also change answers yourself.</p>}
      <div className="actions">
        <button type="button" className="primary big" onClick={() => void v.start()}><Icon name={simulated ? "play" : "mic"} />{simulated ? "Play the conversation" : failed ? "Try voice again" : first ? "Start voice" : "Start voice again"}</button>
        <button type="button" className="big" onClick={onType}>{first ? "I'd rather type" : "Continue on screen"}</button>
      </div>
    </div>
  );
}

/** Answers that were heard but could not be confirmed by voice. */
function ConfirmOnScreen({ app, fields, onEdit }: { app: Application; fields: FieldView[]; onEdit: (f: FieldView) => void }) {
  if (fields.length === 0) return null;
  return (
    <div className="notice">
      <p>These answers were heard but not confirmed. Check them and confirm, or change them.</p>
      <ul className="voice-confirm">
        {fields.map((f) => (
          <li key={f.key}>
            <span>{f.question} <strong>{f.pending!.display}</strong></span>
            <button type="button" className="primary" disabled={app.busy} onClick={() => void app.run({ type: "confirm", address: f.address, candidateId: f.pending!.candidateId })}>Confirm: {f.pending!.display}</button>
            <button type="button" className="link" onClick={() => onEdit(f)}>Change</button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Transcript({ voice: { session: v } }: { voice: ApplicationVoice }) {
  const [copied, setCopied] = useState(false);
  const turns = new Map(Object.entries(v.turns).concat((v.snapshot?.inputTurns ?? []).map((t) => [t.itemId, t])));
  const captions = v.captions.captions.filter((x) => (x.role === "user" ? userCaptionView(x, turns.get(x.itemId)?.decision, turns.get(x.itemId)?.reason, false).visible : x.phase !== "queued"));
  if (captions.length === 0) return null;
  const lineOf = (x: (typeof captions)[number]) => `${x.role === "user" ? "You" : "Assistant"}: ${x.role === "user" ? x.text : displayedText(x)}`;
  return (
    <details className="voice-transcript">
      <summary><Icon name="chevron" />Transcript</summary>
      <div className="voice-lines" tabIndex={0} role="group" aria-label="What was said"><ul aria-live="off">
        {captions.map((x) => (
          <li key={x.key} className={x.role}>
            <span className="who">{x.role === "user" ? "You" : "Assistant"}{x.role === "assistant" && x.phase === "interrupted" ? ` (${assistantLabel(x)})` : ""}</span>
            <span>{x.role === "user" ? x.text || "…" : displayedText(x)}</span>
          </li>
        ))}
      </ul></div>
      <button type="button" className="link" onClick={() => void navigator.clipboard.writeText(captions.map(lineOf).join("\n")).then(() => setCopied(true), () => setCopied(false))}>{copied ? "Copied" : "Copy transcript"}</button>
      <p className="hint">What was said is shown here only and is not saved. The form shows what was saved.</p>
    </details>
  );
}

function Control({ icon, label, ...p }: { icon: IconName; label: string } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" {...p}><Icon name={icon} size={22} /><span>{label}</span></button>;
}

function Controls({ voice, onType, typing }: { voice: ApplicationVoice; onType: () => void; typing: boolean }) {
  const { session: v, live, state } = voice;
  if (!live) return <div className="voice-controls" role="group" aria-label="Voice controls"><Control icon="end" label="Cancel" className="end" disabled={v.phase === "ending"} onClick={() => void v.stop()} /></div>;
  return (
    <div className="voice-controls" role="group" aria-label="Voice controls">
      {v.holdToTalk && (
        <button type="button" className="talk" aria-pressed={v.talking} disabled={v.paused} onPointerDown={() => v.talk(true)} onPointerUp={() => v.talk(false)} onPointerLeave={() => v.talking && v.talk(false)} onPointerCancel={() => v.talk(false)}
          onKeyDown={(e) => { if ([" ", "Enter"].includes(e.key) && !e.repeat) { e.preventDefault(); v.talk(true); } }} onKeyUp={(e) => { if ([" ", "Enter"].includes(e.key)) { e.preventDefault(); v.talk(false); } }} onBlur={() => v.talking && v.talk(false)} onContextMenu={(e) => e.preventDefault()}>
          <Icon name="mic" size={24} />{v.talking ? "Speak now, then let go" : "Hold to talk"}
        </button>
      )}
      {!v.holdToTalk && <Control icon={v.muted ? "micOff" : "mic"} label={v.muted ? "Unmute" : "Mute"} aria-label={v.muted ? "Unmute microphone" : "Mute microphone"} className={v.muted ? "on" : ""} disabled={v.paused} onClick={v.toggleMute} />}
      <Control icon={v.paused ? "play" : "pause"} label={v.paused ? "Resume" : "Pause"} className={v.paused ? "on" : ""} onClick={v.paused ? v.resume : v.pause} />
      <Control icon="stop" label="Interrupt" aria-label="Interrupt the assistant" disabled={state !== "speaking"} onClick={() => void v.interrupt()} />
      <Control icon="keyboard" label="Type" aria-label="Type answer" aria-pressed={typing} onClick={onType} />
      <Control icon={v.holdToTalk ? "wave" : "hand"} label={v.holdToTalk ? "Open mic" : "Noisy?"} aria-label={v.holdToTalk ? "Open mic: keep the microphone open" : "Noisy? Hold a button to talk"} disabled={v.paused} onClick={v.toggleHoldToTalk} />
      <Control icon="end" label="End" aria-label="End conversation" className="end" onClick={() => void v.stop()} />
    </div>
  );
}

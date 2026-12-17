"use client";

import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type { FieldView, PersonView } from "@/core/application/view";
import { TalkButton } from "../voice/TalkButton";
import { voiceStateText } from "../voice/voice-state";
import type { VoiceSession } from "../voice/session";
import { FormView, type FormPlace } from "./FormView";
import { GuidedScreen } from "./GuidedScreen";
import { HouseholdScreen } from "./HouseholdScreen";
import { Icon, type IconName } from "./Icon";
import { ReviewScreen } from "./ReviewScreen";
import { type Application } from "./use-application";
import { type ApplicationVoice, useApplicationVoice } from "./use-application-voice";
import { useMedia } from "./use-media";
import { VoicePanel } from "./VoicePanel";

export type ScreenName = "guided" | "form" | "household" | "review";
const TABS: { name: ScreenName; label: ReactNode }[] = [
  { name: "guided", label: <span>One question <span className="roomy">at a time</span></span> },
  { name: "form", label: "All sections" },
  { name: "household", label: "Household" },
  { name: "review", label: "Review" },
];
/** Wide enough for conversation and form next to each other: desktops and tablets held sideways. */
const SIDE_BY_SIDE = "(min-width: 1000px)";
/** Kept for this visit only. Nothing is written to the browser's storage. */
let rememberedTheme: "split" | "dark" = "split";

export interface WorkspaceProps {
  app: Application;
  onLeave?: (() => void) | undefined;
  /** The simulated demo: nothing is saved and the voice is not real. */
  simulated?: boolean;
  initialScreen?: ScreenName | undefined;
}

/** With a voice session. Its own component because the session must outlive every change of layout and screen. */
export function VoiceWorkspace({ session, ...props }: WorkspaceProps & { session: VoiceSession }) {
  const voice = useApplicationVoice(props.app, session);
  const { bindAudio } = session;
  return (
    <>
      <Workspace {...props} voice={voice} />
      {/* Never hidden or moved with the panels: the assistant is heard in every view. */}
      <audio ref={bindAudio} autoPlay />
    </>
  );
}

/** Conversation on the left, application on the right. On smaller screens one at a time, both always running. */
export function Workspace({ app, voice, onLeave, simulated = false, initialScreen = "guided" }: WorkspaceProps & { voice: ApplicationVoice | null }) {
  const wide = useMedia(SIDE_BY_SIDE, true);
  /** Wide screens. voice: the conversation alone. form: the application alone. */
  const [layout, setLayout] = useState<"split" | "voice" | "form">("split");
  /** Smaller screens. */
  const [pane, setPane] = useState<"voice" | "form">("form");
  const [screen, setScreen] = useState<ScreenName>(voice?.live ? "form" : initialScreen);
  /** Where the person opened the form. Null: it follows the current question. */
  const [opened, setOpened] = useState<(FormPlace & { /** Opened for one answer: follow again after it. */ forAnswer: boolean }) | null>(null);
  const [theme, setTheme] = useState(rememberedTheme);
  const main = useRef<HTMLElement>(null);

  const live = voice?.live ?? false;
  const [wasLive, setWasLive] = useState(live);
  if (live !== wasLive) {
    setWasLive(live);
    // The conversation starts: show the form that it fills in.
    if (live) {
      setScreen("form");
      setOpened(null);
      if (layout === "form") setLayout("split");
    }
  }

  const step = app.view.steps[0];
  const c = live ? voice!.conversation : null;
  const asking = c && c.kind !== "done" ? { key: c.key, sectionId: voice!.field?.sectionId ?? (c.listId ? (app.groups.get(c.listId)?.sectionId ?? null) : null), personId: c.personId, together: c.group ?? [] } : null;
  const planned: FormPlace = { sectionId: step?.sectionId ?? app.view.sections[0]!.sectionId, personId: step && "key" in step ? (app.personOf(app.fields.get(step.key)!.address.recordId)?.recordId ?? null) : null, focusKey: null };
  const place: FormPlace = opened ?? (asking ? { sectionId: asking.sectionId, personId: asking.personId, focusKey: null } : planned);

  /** The button that was used disappears with its panel, so the keyboard continues in the form. */
  const focusForm = () => setTimeout(() => main.current?.focus({ preventScroll: true }), 0);
  const showForm = () => {
    setPane("form");
    if (layout === "voice") setLayout("split");
  };
  const open = (p: Partial<FormPlace>, forAnswer = false) => {
    setOpened({ sectionId: null, personId: null, focusKey: null, ...p, forAnswer });
    setScreen("form");
    showForm();
  };
  /** Outside the section about people, start with everyone: a leftover choice would hide other people's items. */
  const visit = (sectionId: string | null) => open({ sectionId });
  const edit = (f: FieldView) => open({ sectionId: f.sectionId, personId: app.personOf(f.address.recordId)?.recordId ?? null, focusKey: f.key }, true);
  const editPerson = (p: PersonView) => open({ sectionId: [...app.groups.values()].find((g) => g.isPeople)!.sectionId, personId: p.recordId });
  const here = useRef(place);
  useEffect(() => { here.current = place; });
  /** An open editor must not disappear because the assistant went on to another question. */
  const onEditing = useCallback((editing: boolean) => {
    setOpened((o) => (editing ? (o ?? { ...here.current, forAnswer: true }) : o?.forAnswer && live ? null : o));
  }, [live]);
  const choose = (name: ScreenName) => {
    if (name === "form") setOpened(null);
    setScreen(name);
  };

  const voiceAlone = voice !== null && (wide ? layout === "voice" : pane === "voice");
  const formVisible = !voiceAlone;
  const voiceVisible = voice !== null && (wide ? layout !== "form" : pane === "voice");
  useEffect(() => {
    if (!voiceAlone || !wide) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setLayout("split"); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [voiceAlone, wide]);

  const { progress } = app.view;
  return (
    <div className="app workspace" data-theme={theme} data-view={!voiceVisible ? "form" : formVisible ? "split" : "voice"}>
      {voice && !wide && (
        <div className="switch" role="group" aria-label="Show">
          <button type="button" aria-pressed={pane === "voice"} onClick={() => setPane("voice")}><Icon name="mic" />Voice</button>
          <button type="button" aria-pressed={pane === "form"} onClick={() => setPane("form")}><Icon name="form" />Application</button>
        </div>
      )}
      {voice && (
        <div className="voice-side" hidden={!voiceVisible}>
          <VoicePanel app={app} voice={voice} simulated={simulated} formVisible={formVisible} visible={voiceVisible} expanded={wide && layout === "voice"} onExpand={wide ? (x) => setLayout(x ? "voice" : "split") : null} onEdit={edit} onReview={() => { setScreen("review"); showForm(); focusForm(); }} onType={() => { setPane("form"); if (wide) setLayout(live ? "split" : "form"); focusForm(); }} />
        </div>
      )}
      <div className="form-side" hidden={!formVisible}>
        <header className="app-head">
          <div className="app-title">
            <h1>Health coverage application</h1>
            <div className="head-actions">
              {app.save && <p className={`save ${app.save}`} role="status">{{ saving: "Saving…", saved: "Saved", failed: "Not saved" }[app.save]}</p>}
              {simulated && <p className="not-kept">Demo, not saved</p>}
              <button type="button" className="plain-button" aria-pressed={theme === "dark"} aria-label="Dark form" title="Dark form" onClick={() => { rememberedTheme = theme === "dark" ? "split" : "dark"; setTheme(rememberedTheme); }}><Icon name={theme === "dark" ? "sun" : "moon"} /></button>
              {onLeave && <button type="button" className="plain-button" onClick={onLeave}>{simulated ? "Leave the demo" : "All applications"}</button>}
            </div>
          </div>
          <div className="meter">
            <progress max={progress.required || 1} value={progress.confirmed} aria-label="Known required questions confirmed" />
            <p><strong>{progress.confirmed} of {progress.required}</strong> required questions confirmed</p>
            <details>
              <summary>What counts?</summary>
              <p>Only required questions known so far. More may appear as you answer. This counts only the questions this page can collect, not the whole official application: {app.view.formTitle} ({app.view.formRevision}). {app.save ? <span>Saved version {app.view.revision}</span> : <span>Version {app.view.revision}, not saved</span>}</p>
            </details>
          </div>
          <div className="tabs" role="group" aria-label="View">
            {TABS.map((t) => <button key={t.name} type="button" aria-pressed={screen === t.name} onClick={() => choose(t.name)}>{t.label}</button>)}
          </div>
        </header>
        <main ref={main} tabIndex={-1}>
          <Notice app={app} />
          {screen === "guided" && <GuidedScreen app={app} onReview={() => setScreen("review")} />}
          {screen === "form" && <FormView app={app} place={place} asking={asking} following={opened === null} visible={formVisible} onOpen={visit} onPerson={(personId) => setOpened({ ...place, personId, forAnswer: false })} onEditing={onEditing} onFollow={() => setOpened(null)} />}
          {screen === "household" && <HouseholdScreen app={app} askingPersonId={asking?.personId ?? null} onEdit={editPerson} />}
          {screen === "review" && <ReviewScreen app={app} onEdit={edit} onSection={visit} />}
        </main>
        {voice && !voiceVisible && <VoiceDock voice={voice} simulated={simulated} switchAbove={!wide} onOpen={() => { setPane("voice"); setLayout("split"); }} onEnd={() => { void voice.session.stop(); focusForm(); }} />}
      </div>
    </div>
  );
}

function Notice({ app }: { app: Application }): ReactNode {
  if (app.notice === "recovered") return <p className="notice" role="alert"><strong>Your earlier change was saved after all.</strong> You now see the latest saved answers. The action you just took was not carried out, so please check whether it is still needed.</p>;
  if (app.notice === "conflict") return <p className="notice" role="alert"><strong>This application was changed somewhere else, such as another tab.</strong> You now see the latest saved answers. Your last action was not saved, so please check whether it is still needed.</p>;
  return null;
}

/** The conversation while only the form is shown: what it is doing, and how to get back to it. */
function VoiceDock({ voice, simulated, switchAbove, onOpen, onEnd }: { voice: ApplicationVoice; simulated: boolean; /** The switch to the conversation is in view anyway. */ switchAbove: boolean; onOpen: () => void; onEnd: () => void }) {
  const { session: v, live, busy, state, conversation: c, person } = voice;
  if (!live && !busy) return <div className="dock"><p>Prefer to talk?</p><button type="button" onClick={onOpen}><Icon name="mic" />{simulated ? "Open the conversation" : "Use voice"}</button></div>;
  const button = (icon: IconName, label: string, name: string, onClick: () => void, p: { id: string; className?: string; disabled?: boolean }) => <button type="button" data-testid={p.id} className={`dock-button ${p.className ?? ""}`} aria-label={name} disabled={p.disabled} onClick={onClick}><Icon name={icon} size={22} /><span>{label}</span></button>;
  return (
    <div className="dock live" role="group" aria-label="Conversation" data-testid="voice-dock" data-state={state}>
      <p><strong>{voiceStateText[state].label}{simulated ? " (simulated)" : ""}</strong>{c?.prompt && <span>{person && <b>{person.label}: </b>}{c.prompt}</span>}</p>
      <div className="dock-controls">
        {live && (v.holdToTalk
          ? <TalkButton session={v} visible className="dock-button talk" label="Hold to talk"><Icon name="mic" size={22} /><span>Hold</span></TalkButton>
          : button(v.muted ? "micOff" : "mic", v.muted ? "Unmute" : "Mute", v.muted ? "Unmute microphone" : "Mute microphone", v.toggleMute, { id: "voice-mute", className: v.muted ? "on" : "", disabled: v.paused }))}
        {live && button(v.paused ? "play" : "pause", v.paused ? "Resume" : "Pause", v.paused ? "Resume conversation" : "Pause conversation", v.paused ? v.resume : v.pause, { id: "voice-pause", className: v.paused ? "on" : "" })}
        {button("end", live ? "End" : "Cancel", live ? "End voice conversation" : "Cancel voice", onEnd, { id: "voice-end", className: "end", disabled: v.phase === "ending" })}
        {!switchAbove && button("expand", "Open", "Open voice", onOpen, { id: "voice-open" })}
      </div>
    </div>
  );
}

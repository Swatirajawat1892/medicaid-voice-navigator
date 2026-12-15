"use client";

import { useEffect, useMemo, useState } from "react";
import type { ApplicationStore } from "@/core/application/store";
import type { FieldView } from "@/core/application/view";
import { ApplicationHome } from "./ApplicationHome";
import { GuidedScreen } from "./GuidedScreen";
import { loadFailure } from "./messages";
import { ReviewScreen } from "./ReviewScreen";
import { SectionNav } from "./SectionNav";
import { SectionScreen } from "./SectionScreen";
import { createServerStore } from "./server-store";
import { VoicePanel } from "./VoicePanel";
import { useApplication } from "./use-application";

/**
 * Chooses between the list of saved applications and one open application.
 * The application ID is kept in the address so that a refresh returns to it.
 * It is not a key: the server checks the session cookie on every request.
 */
export function ApplicationApp({ initialId }: { initialId: string | null }) {
  const [id, setId] = useState(initialId);
  useEffect(() => {
    const onBack = () => setId(new URLSearchParams(window.location.search).get("id"));
    window.addEventListener("popstate", onBack);
    return () => window.removeEventListener("popstate", onBack);
  }, []);
  const go = (next: string | null) => {
    window.history.pushState(null, "", next ? `?id=${encodeURIComponent(next)}` : window.location.pathname);
    setId(next);
  };
  const store = useMemo(() => (id ? createServerStore(id) : null), [id]);
  return store ? <ApplicationShell key={id} store={store} voiceFor={id!} onLeave={() => go(null)} /> : <ApplicationHome onOpen={go} />;
}

type Screen = { name: "guided" } | { name: "section"; id: string; focusKey: string | null } | { name: "review" };

/** The application UI. Knows only the store interface and the projected view. */
export function ApplicationShell({ store, voiceFor, onLeave }: { store: ApplicationStore; /** Saved application that may be filled in by voice. */ voiceFor?: string; onLeave?: () => void }) {
  const { app, failed, reload } = useApplication(store);
  const [screen, setScreen] = useState<Screen>({ name: "guided" });
  const [person, setPerson] = useState<string | null>(null);

  if (failed && !app) return <div className="app"><div className="panel" role="alert"><h1>The application couldn&apos;t be loaded</h1><p>{loadFailure[failed]}</p><div className="actions"><button type="button" className="primary" onClick={reload}>Try again</button>{onLeave && <button type="button" onClick={onLeave}>All applications</button>}</div></div></div>;
  if (!app) return <div className="app"><p role="status">Loading the application…</p></div>;

  const { progress, sections } = app.view;
  const open = (id: string, focusKey: string | null = null) => setScreen({ name: "section", id, focusKey });
  /** Outside the section about people, start with everyone: a leftover choice would hide other people's items. */
  const visit = (id: string) => {
    if (!sections.find((s) => s.sectionId === id)!.groups.some((g) => g.isPeople)) setPerson(null);
    open(id);
  };
  const edit = (f: FieldView) => {
    setPerson(app.personOf(f.address.recordId)?.recordId ?? null);
    open(f.sectionId, f.key);
  };
  const section = screen.name === "section" ? sections.find((s) => s.sectionId === screen.id)! : null;
  const tabs = [
    { name: "guided", label: "One question at a time", go: () => setScreen({ name: "guided" }) },
    { name: "section", label: "All sections", go: () => visit(app.view.steps[0]?.sectionId ?? sections[0]!.sectionId) },
    { name: "review", label: "Review", go: () => setScreen({ name: "review" }) },
  ];

  return (
    <div className="app">
      <header className="app-head">
        <div>
          <h1>Health coverage application</h1>
          <p className="hint">{app.view.formTitle} ({app.view.formRevision})</p>
        </div>
        <div className="actions">
          {app.save && <p className={`save ${app.save}`} role="status">{{ saving: "Saving…", saved: "Saved", failed: "Not saved" }[app.save]}</p>}
          {onLeave && <button type="button" onClick={onLeave}>All applications</button>}
        </div>
      </header>
      {app.notice === "recovered" && <p className="notice" role="alert"><strong>Your earlier change was saved after all.</strong> You now see the latest saved answers. The action you just took was not carried out, so please check whether it is still needed.</p>}
      {app.notice === "conflict" && <p className="notice" role="alert"><strong>This application was changed somewhere else, such as another tab.</strong> You now see the latest saved answers. Your last action was not saved, so please check whether it is still needed.</p>}
      {voiceFor && <VoicePanel app={app} applicationId={voiceFor} onEdit={edit} />}
      <div className="meter">
        <progress max={progress.required || 1} value={progress.confirmed} aria-label="Known required questions confirmed" />
        <p>
          <strong>{progress.confirmed} of {progress.required}</strong> required questions known so far are confirmed. More may appear as you answer. This counts only the questions this page can collect, not the whole official application.
        </p>
      </div>
      <div className="tabs" role="group" aria-label="View">
        {tabs.map((t) => <button key={t.name} type="button" aria-pressed={screen.name === t.name} onClick={t.go}>{t.label}</button>)}
      </div>
      <div className="app-body">
        <SectionNav view={app.view} current={section?.sectionId ?? (screen.name === "guided" ? (app.view.steps[0]?.sectionId ?? null) : null)} onSelect={visit} />
        <main>
          {screen.name === "guided" && <GuidedScreen app={app} onReview={() => setScreen({ name: "review" })} />}
          {section && screen.name === "section" && <SectionScreen key={`${section.sectionId}:${screen.focusKey}`} app={app} section={section} person={person} onPerson={setPerson} focusKey={screen.focusKey} />}
          {screen.name === "review" && <ReviewScreen app={app} onEdit={edit} onSection={visit} />}
        </main>
      </div>
    </div>
  );
}

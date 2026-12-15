"use client";

import { useMemo, useState } from "react";
import { createInMemoryStore, type ApplicationStore } from "@/core/application/store";
import type { FieldView } from "@/core/application/view";
import { ohioMedicaidRegistry } from "@forms/ohio-medicaid/2025-11";
import { syntheticHousehold } from "@forms/ohio-medicaid/2025-11/synthetic-application";
import { ConfirmDialog } from "./ConfirmDialog";
import { GuidedScreen } from "./GuidedScreen";
import { ReviewScreen } from "./ReviewScreen";
import { SectionNav } from "./SectionNav";
import { SectionScreen } from "./SectionScreen";
import { useApplication } from "./use-application";

/** Chooses the store. TASK-003C replaces only this component's store. */
export function ApplicationApp({ asOf }: { asOf: string }) {
  const [session, setSession] = useState<{ n: number; example: boolean }>({ n: 0, example: false });
  const [ask, setAsk] = useState<boolean | null>(null);
  const store = useMemo(
    () => createInMemoryStore(ohioMedicaidRegistry, { asOf, ...(session.example ? { initial: syntheticHousehold().scenario.state } : {}) }),
    // A new session always means a new store.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [session.n, asOf],
  );
  return (
    <>
      <ApplicationShell key={session.n} store={store} onRestart={setAsk} />
      {ask !== null && (
        <ConfirmDialog title={ask ? "Load the example family?" : "Start over?"} confirmLabel={ask ? "Load example" : "Start over"} cancelLabel="Keep working" onCancel={() => setAsk(null)} onConfirm={() => { setSession((s) => ({ n: s.n + 1, example: ask })); setAsk(null); }}>
          <p>Everything entered so far on this page will be lost.</p>
        </ConfirmDialog>
      )}
    </>
  );
}

type Screen = { name: "guided" } | { name: "section"; id: string; focusKey: string | null } | { name: "review" };

/** The application UI. Knows only the store interface and the projected view. */
export function ApplicationShell({ store, onRestart }: { store: ApplicationStore; onRestart?: (example: boolean) => void }) {
  const { app, failed, reload } = useApplication(store);
  const [screen, setScreen] = useState<Screen>({ name: "guided" });
  const [person, setPerson] = useState<string | null>(null);

  if (failed && !app) return <div className="app"><p className="problem" role="alert">The application couldn&apos;t be loaded. <button type="button" onClick={reload}>Try again</button></p></div>;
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
        {onRestart && (
          <div className="actions">
            <button type="button" onClick={() => onRestart(true)}>Load example family</button>
            <button type="button" onClick={() => onRestart(false)}>Start over</button>
          </div>
        )}
      </header>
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

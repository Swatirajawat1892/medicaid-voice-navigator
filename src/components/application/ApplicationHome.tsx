"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ApplicationSummary } from "@/core/application/repository";
import { type StoreCode, StoreError } from "@/core/application/store";
import { ConfirmDialog } from "./ConfirmDialog";
import { loadFailure } from "./messages";
import { archiveApplication, createApplication, listApplications } from "./server-store";

const when = (iso: string) => new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));
const codeOf = (e: unknown): StoreCode => (e instanceof StoreError ? e.code : "UNAVAILABLE");

/** Saved applications of this browser: continue one, start one, or archive one. */
export function ApplicationHome({ onOpen }: { onOpen: (id: string) => void }) {
  const [items, setItems] = useState<ApplicationSummary[] | null>(null);
  const [error, setError] = useState<StoreCode | null>(null);
  const [busy, setBusy] = useState(false);
  const [archiving, setArchiving] = useState<ApplicationSummary | null>(null);

  /** One ID per button until it succeeds. */
  const requests = useRef<Partial<Record<"empty" | "example", string>>>({});

  const refresh = useCallback(() => listApplications().then((a) => { setItems(a); setError(null); }, (e: unknown) => setError(codeOf(e))), []);
  useEffect(() => { void refresh(); }, [refresh]);

  const attempt = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(codeOf(e));
    } finally {
      setBusy(false);
    }
  };
  const start = (kind: "empty" | "example") => attempt(async () => {
    const requestId = (requests.current[kind] ??= crypto.randomUUID());
    const id = await createApplication(kind, requestId);
    delete requests.current[kind];
    onOpen(id);
  });

  return (
    <div className="app">
      <header className="app-head"><h1>Health coverage application</h1></header>
      <main>
        <section className="panel home" aria-labelledby="home-title">
          <h2 id="home-title">Your applications</h2>
          {error && <div className="problem" role="alert"><p>{loadFailure[error]}</p><button type="button" disabled={busy} onClick={() => attempt(refresh)}>Try again</button></div>}
          {items === null && !error && <p role="status">Loading saved applications…</p>}
          {items?.length === 0 && <p className="hint">You have no saved applications in this browser yet.</p>}
          {items !== null && items.length > 0 && (
            <ul className="rows">
              {items.map((a) => {
                const name = a.title ?? "Application from another form version";
                return (
                  <li key={a.applicationId} className="row">
                    <div className="row-text">
                      <span className="row-a">{name}</span>
                      <span className="hint">{a.progress ? `${a.progress.confirmed} of ${a.progress.required} known required questions confirmed. ` : "This can't be opened here. "}Last saved {when(a.updatedAt)}</span>
                    </div>
                    {a.title !== null && <button type="button" className="primary" disabled={busy} aria-label={`Continue: ${name}`} onClick={() => onOpen(a.applicationId)}>Continue</button>}
                    <button type="button" disabled={busy} aria-label={`Archive: ${name}`} onClick={() => setArchiving(a)}>Archive</button>
                  </li>
                );
              })}
            </ul>
          )}
          <div className="actions">
            <button type="button" className={items?.length ? "" : "primary"} disabled={busy} onClick={() => start("empty")}>Start a new application</button>
            <button type="button" disabled={busy} onClick={() => start("example")}>Start with the example family</button>
          </div>
          <p className="hint">Saved applications can only be opened from this browser. Clearing its cookies removes access to them.</p>
        </section>
      </main>
      {archiving && (
        <ConfirmDialog title="Archive this application?" confirmLabel="Archive" cancelLabel="Keep" onCancel={() => setArchiving(null)} onConfirm={() => { const id = archiving.applicationId; setArchiving(null); void attempt(async () => { await archiveApplication(id); await refresh(); }); }}>
          <p>It will no longer be listed here, and it can&apos;t be changed or brought back from this page.</p>
        </ConfirmDialog>
      )}
    </div>
  );
}

"use client";

import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import type { ApplicationStore } from "@/core/application/store";
import { openApplicationSession, useVoiceSession } from "../voice/use-voice-session";
import { ApplicationHome } from "./ApplicationHome";
import { loadFailure } from "./messages";
import { createServerStore, requestVoiceGrant } from "./server-store";
import { type Application, useApplication } from "./use-application";
import { VoiceWorkspace, Workspace, type WorkspaceProps } from "./Workspace";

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

/** The real voice session of a saved application. Voice is started with a single-use permission from the page's own API. */
function LiveVoice({ applicationId, ...props }: WorkspaceProps & { applicationId: string }) {
  const open = useCallback(async () => openApplicationSession(await requestVoiceGrant(applicationId)), [applicationId]);
  return <VoiceWorkspace {...props} session={useVoiceSession(open)} />;
}

/** The application UI. Knows only the store interface and the projected view. */
export function ApplicationShell({ store, voiceFor, onLeave, children }: { store: ApplicationStore; /** Saved application that may be filled in by voice. */ voiceFor?: string; onLeave?: () => void; /** Another kind of voice session, such as the demo's. */ children?: (app: Application) => ReactNode }) {
  const { app, failed, reload } = useApplication(store);
  if (failed && !app) return (
    <div className="app plain-page">
      <div className="panel" role="alert">
        <h1>The application couldn&apos;t be loaded</h1>
        <p>{loadFailure[failed]}</p>
        <div className="actions"><button type="button" className="primary" onClick={reload}>Try again</button>{onLeave && <button type="button" onClick={onLeave}>All applications</button>}</div>
      </div>
    </div>
  );
  if (!app) return <div className="app plain-page"><p className="loading" role="status">Loading the application…</p></div>;
  if (children) return children(app);
  return voiceFor ? <LiveVoice app={app} applicationId={voiceFor} onLeave={onLeave} /> : <Workspace app={app} voice={null} onLeave={onLeave} />;
}

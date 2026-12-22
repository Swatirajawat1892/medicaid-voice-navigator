"use client";

import { useEffect } from "react";
import type { FieldView, PersonView } from "@/core/application/view";
import type { ConversationView, VoiceSession } from "../voice/session";
import { deriveVoiceState, type VoiceState } from "../voice/voice-state";
import type { Application } from "./use-application";

/** Saved changes on screen reach the assistant after a short pause, so several quick edits interrupt it once. */
const TELL_VOICE_AFTER_MS = 1_200;

/** The voice session together with what it means for the open application. */
export interface ApplicationVoice {
  session: VoiceSession;
  state: VoiceState;
  /** Connected. */
  live: boolean;
  busy: boolean;
  conversation: ConversationView | null;
  /** The question being talked about, from the page's own view. */
  field: FieldView | null;
  person: PersonView | null;
  /** Answers read back together now. */
  together: FieldView[];
  /** Answers that could not be confirmed by voice. */
  toConfirm: FieldView[];
}

/**
 * Keeps page and call in step. Both only tell each other that something
 * changed; every answer shown comes from the page's own saved view.
 */
export function useApplicationVoice(app: Application, session: VoiceSession): ApplicationVoice {
  const live = session.phase === "connected";
  const c = session.snapshot?.conversation ?? null;
  const ended = live && session.snapshot?.session.status === "ended";
  const { sync } = app;
  const { applicationChanged, stop, paused } = session;
  const mine = app.view.revision;
  const theirs = c?.revision ?? null;
  // Voice saved something: show the saved state.
  useEffect(() => {
    if (theirs !== null && theirs > mine) void sync();
  }, [theirs, mine, sync]);
  // The page saved something: let the assistant know. Not while paused, because it could start to speak.
  useEffect(() => {
    if (!live || paused || theirs === null || mine <= theirs) return;
    const t = setTimeout(() => void applicationChanged(), TELL_VOICE_AFTER_MS);
    return () => clearTimeout(t);
  }, [live, paused, mine, theirs, applicationChanged]);
  // Ended by the server, for example because voice was started in another tab.
  useEffect(() => {
    if (ended) void stop();
  }, [ended, stop]);

  const pending = (keys: readonly string[] | undefined) => (keys ?? []).map((k) => app.fields.get(k)).filter((f): f is FieldView => !!f?.pending);
  return {
    session, live, conversation: c,
    state: deriveVoiceState(session),
    busy: session.phase === "requesting_mic" || session.phase === "connecting" || session.phase === "ending",
    field: (c?.key && app.fields.get(c.key)) || null,
    person: (c?.personId && app.people.get(c.personId)) || null,
    together: pending(c?.group),
    toConfirm: pending(c?.confirmOnScreen),
  };
}

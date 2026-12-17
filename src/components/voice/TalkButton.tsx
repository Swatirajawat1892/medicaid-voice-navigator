"use client";

import { type ReactNode, useCallback, useEffect, useRef } from "react";
import type { VoiceSession } from "./session";

const KEYS = [" ", "Enter"];

/**
 * Open the microphone by holding. A press ends when the same finger or key
 * lets go anywhere, and also when the button disappears: another layout,
 * another view, another window. The microphone never stays open because an
 * event was missed.
 */
export function TalkButton({ session: v, visible, className, label, children }: { session: Pick<VoiceSession, "talk" | "talking" | "paused">; visible: boolean; className: string; label?: string; children: ReactNode }) {
  /** The finger or key that holds it. */
  const by = useRef<number | string | null>(null);
  const talk = useRef(v.talk);
  useEffect(() => { talk.current = v.talk; });
  const down = (who: number | string) => {
    if (by.current !== null || v.paused) return;
    by.current = who;
    v.talk(true);
  };
  const up = useCallback((who?: number | string) => {
    if (by.current === null || (who !== undefined && who !== by.current)) return;
    by.current = null;
    talk.current(false);
  }, []);
  useEffect(() => {
    const pointer = (e: PointerEvent) => up(e.pointerId ?? 0);
    const key = (e: KeyboardEvent) => { if (KEYS.includes(e.key)) up("key"); };
    const away = () => up();
    const hidden = () => { if (document.hidden) up(); };
    window.addEventListener("pointerup", pointer);
    window.addEventListener("pointercancel", pointer);
    window.addEventListener("keyup", key);
    window.addEventListener("blur", away);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("pointerup", pointer);
      window.removeEventListener("pointercancel", pointer);
      window.removeEventListener("keyup", key);
      window.removeEventListener("blur", away);
      document.removeEventListener("visibilitychange", hidden);
      up();
    };
  }, [up]);
  // Still there, but not to be seen, or paused in the meantime.
  useEffect(() => { if (!visible || v.paused) up(); }, [visible, v.paused, up]);

  return (
    <button type="button" data-testid="voice-talk" className={className} aria-label={label} aria-pressed={v.talking} disabled={v.paused}
      onPointerDown={(e) => { if (e.button === 0) down(e.pointerId ?? 0); }} onPointerLeave={(e) => up(e.pointerId ?? 0)}
      onKeyDown={(e) => { if (!KEYS.includes(e.key)) return; e.preventDefault(); if (!e.repeat) down("key"); }} onKeyUp={(e) => { if (KEYS.includes(e.key)) e.preventDefault(); }}
      onBlur={() => up()} onContextMenu={(e) => e.preventDefault()}>
      {children}
    </button>
  );
}

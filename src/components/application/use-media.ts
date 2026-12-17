"use client";

import { useCallback, useSyncExternalStore } from "react";

/** Whether a media query matches. Where that can't be known, `fallback`. */
export function useMedia(query: string, fallback: boolean): boolean {
  const subscribe = useCallback((changed: () => void) => {
    const m = window.matchMedia?.(query);
    m?.addEventListener("change", changed);
    return () => m?.removeEventListener("change", changed);
  }, [query]);
  return useSyncExternalStore(subscribe, () => window.matchMedia?.(query).matches ?? fallback, () => fallback);
}

"use client";

import { useEffect, useRef } from "react";
import type { ApplicationView, SectionView } from "@/core/application/view";

function status(s: SectionView): { text: string; tone: string } {
  if (s.applicability === "not_applicable") return { text: "Not needed", tone: "" };
  if (s.applicability === "undetermined") return { text: "May be needed", tone: "" };
  if (s.implementation === "manual_only") return { text: "By hand", tone: "info" };
  if (s.implementation === "informational") return { text: "Information only", tone: "" };
  if (s.implementation !== "implemented") return { text: "Needed, not available here yet", tone: "warn" };
  const n = (s.counts.pending ?? 0) + (s.counts.needs_review ?? 0) + (s.counts.needs_clarification ?? 0);
  if (n) return { text: `${s.confirmed} of ${s.required} confirmed, ${n} to check`, tone: "warn" };
  // An appendix that only says which extra pages are needed has no questions of its own.
  if (s.required === 0) return { text: s.isAppendix ? "Extra pages needed" : "No required questions yet", tone: "" };
  return { text: `${s.confirmed} of ${s.required} confirmed`, tone: s.confirmed === s.required ? "ok" : "" };
}

export function SectionNav({ view, current, onSelect }: { view: ApplicationView; current: string | null; onSelect: (id: string) => void }) {
  const list = useRef<HTMLUListElement>(null);
  // On narrow screens the list is a sideways strip: keep the current section in it visible.
  useEffect(() => {
    const ul = list.current;
    const item = ul?.querySelector<HTMLElement>("[aria-current]")?.parentElement;
    if (ul && item) ul.scrollLeft = item.offsetLeft - ul.offsetLeft - 8;
  }, [current]);
  return (
    <nav aria-label="Application sections">
      <ul ref={list}>
        {view.sections.map((s) => {
          const st = status(s);
          return (
            <li key={s.sectionId}>
              <button type="button" aria-current={current === s.sectionId ? "true" : undefined} className={s.applicability === "not_applicable" ? "muted" : undefined} onClick={() => onSelect(s.sectionId)}>
                <span>{s.title}</span>
                <small className={st.tone}>{st.text}</small>
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

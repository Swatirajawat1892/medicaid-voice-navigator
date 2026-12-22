"use client";

import { useEffect, useMemo, useRef } from "react";
import type { SectionView } from "@/core/application/view";
import { FormContext } from "./FieldRow";
import { Icon } from "./Icon";
import { SectionBody } from "./SectionScreen";
import type { Application } from "./use-application";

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

/** Where the form is open. */
export interface FormPlace {
  sectionId: string | null;
  /** Whose answers are shown, where a section has several people. */
  personId: string | null;
  /** A question to open for editing. */
  focusKey: string | null;
}

/**
 * The whole application, one section open at a time. While the assistant is
 * talking it follows the question; as soon as the person opens something else
 * or edits an answer, it stays there until they come back.
 */
export function FormView({ app, place, asking, following, visible, onOpen, onPerson, onEditing, onFollow }: {
  app: Application;
  place: FormPlace;
  /** The question of the conversation, if there is one. */
  asking: { key: string | null; sectionId: string | null; personId: string | null; together: readonly string[] } | null;
  following: boolean;
  visible: boolean;
  onOpen: (sectionId: string | null) => void;
  onPerson: (id: string | null) => void;
  onEditing: (editing: boolean) => void;
  onFollow: () => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const askingKey = asking?.key ?? null;
  const target = askingKey ?? asking?.sectionId ?? null;
  useEffect(() => {
    if (!following || !visible || target === null) return;
    const el = [...(list.current?.querySelectorAll<HTMLElement>("[data-key], [data-section]") ?? [])].find((x) => x.dataset.key === target || x.dataset.section === target);
    el?.scrollIntoView?.({ block: askingKey ? "center" : "start", behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    // Again with a new revision: the question often changes just before the saved answers arrive and move the rows.
  }, [target, askingKey, following, visible, place.sectionId, place.personId, app.view.revision]);
  const together = asking?.together.join(" ") ?? "";
  const askingPersonId = asking?.personId ?? null;
  const context = useMemo(() => ({ asking: together ? together.split(" ") : askingKey ? [askingKey] : [], askingPersonId, onEditing }), [together, askingKey, askingPersonId, onEditing]);

  return (
    <FormContext.Provider value={context}>
      <div className="sections" ref={list}>
        {app.view.sections.map((s) => <Section key={s.sectionId} app={app} section={s} open={s.sectionId === place.sectionId} asking={s.sectionId === asking?.sectionId} place={place} onOpen={onOpen} onPerson={onPerson} />)}
      </div>
      {asking && !following && <div className="follow"><button type="button" className="primary" onClick={onFollow}><Icon name="wave" />Go to the current question</button></div>}
    </FormContext.Provider>
  );
}

function Section({ app, section: s, open, asking, place, onOpen, onPerson }: { app: Application; section: SectionView; open: boolean; asking: boolean; place: FormPlace; onOpen: (id: string | null) => void; onPerson: (id: string | null) => void }) {
  const st = status(s);
  const id = `section-${s.sectionId}`;
  return (
    <section className={`section${open ? " open" : ""}${asking ? " current" : ""}${s.applicability === "not_applicable" ? " muted" : ""}`} data-section={s.sectionId} aria-labelledby={`${id}-title`}>
      <h2>
        <button type="button" id={`${id}-title`} aria-expanded={open} aria-controls={id} onClick={() => onOpen(open ? null : s.sectionId)}>
          <span className="section-title">{s.title}</span>
          <small className={st.tone}>{st.tone === "ok" && <Icon name="check" size={16} />}{st.text}</small>
          <Icon name="chevron" />
        </button>
      </h2>
      <div id={id} className="section-body" hidden={!open}>
        {open && <SectionBody key={place.focusKey} app={app} section={s} person={place.personId} onPerson={onPerson} focusKey={place.focusKey} />}
      </div>
    </section>
  );
}

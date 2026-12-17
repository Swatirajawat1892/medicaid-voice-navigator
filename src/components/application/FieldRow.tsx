"use client";

import { createContext, useContext, useState } from "react";
import type { FieldView } from "@/core/application/view";
import { Icon } from "./Icon";
import { QuestionCard } from "./QuestionCard";
import { StatusPill } from "./StatusPill";
import type { Application } from "./use-application";

const ACTION: Partial<Record<FieldView["state"], string>> = { confirmed: "Change", pending: "Check", needs_review: "Check", needs_clarification: "Answer", unanswered: "Answer", deferred: "Answer", declined: "Answer" };

/** What the rows of an open section have to know about the conversation. */
export const FormContext = createContext<{ /** The questions the assistant is asking now. Several when answers are read back together. */ asking: readonly string[]; /** The person they are about. */ askingPersonId: string | null; /** An answer is being edited, or no longer. */ onEditing: (editing: boolean) => void }>({ asking: [], askingPersonId: null, onEditing: () => undefined });

/** One question in a section: its answer and status, and the same question card when opened. */
export function FieldRow({ app, field, startOpen = false }: { app: Application; field: FieldView; startOpen?: boolean }) {
  const { asking: now, onEditing } = useContext(FormContext);
  const [open, setOpen] = useState(startOpen);
  // A question can stop applying, or become manual, while it is open.
  const action = ACTION[field.state] ?? (field.statedNotApplicable ? "Change" : undefined);
  const value = field.pending?.display ?? field.confirmed ?? field.previous;
  // Marks an answer that arrived while the row was in view.
  const [seen, setSeen] = useState({ value, state: field.state, fresh: 0 });
  if (seen.value !== value || seen.state !== field.state) setSeen({ value, state: field.state, fresh: seen.fresh + 1 });
  const asking = now.includes(field.key);
  const toggle = (next: boolean) => {
    setOpen(next);
    onEditing(next);
  };
  return (
    <li className={`row ${field.state}${asking ? " asking" : ""}`} data-key={field.key}>
      {open && action ? (
        <QuestionCard key={field.key} app={app} field={field} onDone={() => toggle(false)} onCancel={() => toggle(false)} headingLevel={4} autoFocus />
      ) : (
        <>
          <div className="row-text">
            {asking && <span className="asking-now"><Icon name="wave" size={16} />Asking now</span>}
            <span className="row-q">{field.question}{!field.required && action && <span className="optional"> (optional)</span>}</span>
            {value !== null && <span key={seen.fresh} className={`row-a${seen.fresh > 0 ? " fresh" : ""}`}>{value}</span>}
          </div>
          <StatusPill state={field.state} />
          {action && <button type="button" onClick={() => toggle(true)} aria-label={`${action}: ${field.question}`}>{action}</button>}
        </>
      )}
    </li>
  );
}

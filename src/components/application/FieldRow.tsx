"use client";

import { useState } from "react";
import type { FieldView } from "@/core/application/view";
import { QuestionCard } from "./QuestionCard";
import { StatusPill } from "./StatusPill";
import type { Application } from "./use-application";

const ACTION: Partial<Record<FieldView["state"], string>> = { confirmed: "Change", pending: "Check", needs_review: "Check", needs_clarification: "Answer", unanswered: "Answer", deferred: "Answer", declined: "Answer" };

/** One question in a section: its answer and status, and the same question card when opened. */
export function FieldRow({ app, field, startOpen = false }: { app: Application; field: FieldView; startOpen?: boolean }) {
  const [open, setOpen] = useState(startOpen);
  // A question can stop applying, or become manual, while it is open.
  const action = ACTION[field.state] ?? (field.statedNotApplicable ? "Change" : undefined);
  const value = field.pending?.display ?? field.confirmed ?? field.previous;
  return (
    <li className={`row ${field.state}`}>
      {open && action ? (
        <QuestionCard key={field.key} app={app} field={field} onDone={() => setOpen(false)} onCancel={() => setOpen(false)} headingLevel={4} autoFocus />
      ) : (
        <>
          <div className="row-text">
            <span className="row-q">{field.question}{!field.required && action && <span className="optional"> (optional)</span>}</span>
            {value !== null && <span className="row-a">{value}</span>}
          </div>
          <StatusPill state={field.state} />
          {action && <button type="button" onClick={() => setOpen(true)} aria-label={`${action}: ${field.question}`}>{action}</button>}
        </>
      )}
    </li>
  );
}

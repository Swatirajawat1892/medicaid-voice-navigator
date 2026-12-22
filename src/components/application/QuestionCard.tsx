"use client";

import { useEffect, useId, useRef, useState } from "react";
import { isClarificationReason } from "@/core/application/clarification";
import type { FieldView } from "@/core/application/view";
import { type Draft, renderers } from "../form-engine/field-renderers";
import { messages, reviewReason } from "./messages";
import { StatusPill } from "./StatusPill";
import type { Application } from "./use-application";

export const spelled = (name: string) => [...name].map((c) => (c === " " ? "space" : c.toUpperCase())).join(" - ");

/** Who or what the answer is about. Always shown, so an answer can't land on the wrong person unnoticed. */
export function Subject({ app, field }: { app: Application; field: FieldView }) {
  const id = field.address.recordId;
  const person = app.personOf(id);
  const record = id === null ? null : app.records.get(id);
  const group = record && app.groups.get(record.groupId);
  const own = record && person && record.recordId === person.recordId;
  return (
    <p className="subject">
      {person ? (
        <>
          About <strong>{person.label}</strong>
          {person.name !== null && ` (Person ${person.number}${person.relationship ? `, ${person.relationship.toLowerCase()}` : ""})`}
          {group && !own && `. ${group.label}, number ${record.number}`}
        </>
      ) : record && group ? (
        `${group.label}, number ${record.number}`
      ) : (
        app.view.sections.find((s) => s.sectionId === field.sectionId)!.title
      )}
    </p>
  );
}

/**
 * Answers one question. Nothing is confirmed by selecting or typing:
 *  - choices: pick, then press a button that names the choice ("Confirm: Yes");
 *  - typed answers: enter, read back exactly as it would be stored, confirm.
 * Use key={field.key} so a draft can never move to another question or person.
 */
export function QuestionCard({ app, field, onDone, onCancel, headingLevel = 2, autoFocus = false }: { app: Application; field: FieldView; onDone: (said: string) => void; onCancel?: () => void; headingLevel?: 2 | 4; autoFocus?: boolean }) {
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const renderer = renderers[field.dataType];
  const start = (): Draft => {
    if (!renderer) return "";
    if (field.editable === null) return renderer.empty;
    const d = renderer.fromValue(field.editable);
    // A kept value can name someone who is no longer a choice; never carry that along unseen.
    return Array.isArray(d) ? d.filter((v) => field.choices.some((c) => c.value === v)) : d;
  };
  const [draft, setDraft] = useState<Draft>(start);
  const [error, setError] = useState<string | null>(null);
  /** The person chose to change a kept or confirmed answer. */
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (autoFocus) heading.current?.focus();
  }, [autoFocus]);

  const Heading = `h${headingLevel}` as "h2" | "h4";
  const at = field.address;
  const spec = { dataType: field.dataType, choices: field.choices, ...field.input };
  const reviewing = field.state === "needs_review" && !editing;
  const canKeep = !field.reviewReasons.includes("INVALID_REFERENCE");
  const problem = field.state === "needs_clarification" && field.pending !== null;
  const readBack = field.pending !== null && !problem && !editing;

  const run = async (c: Parameters<Application["run"]>[0], said: string | null) => {
    const r = await app.run(c);
    setError(r.ok ? null : messages[r.code]);
    if (r.ok && said !== null) onDone(said);
    return r;
  };
  const confirm = (candidateId: string, display: string) => run({ type: "confirm", address: at, candidateId }, `Confirmed: ${display}`);
  const submit = async () => {
    if (!renderer || app.busy) return;
    if (renderer.isEmpty(draft)) return setError(messages.EMPTY);
    const r = await app.run({ type: "propose", address: at, raw: renderer.toRaw(draft, spec) });
    if (!r.ok) {
      setError(messages[r.code]);
      // Remember that this question needs a clearer answer, unless a confirmed one is being corrected.
      if (r.needsClarification && isClarificationReason(r.code) && field.confirmed === null && field.previous === null && !field.pending) await app.run({ type: "clarify", address: at, reason: r.code });
      return;
    }
    setError(null);
    setEditing(false);
    // The button already named the chosen option, so pressing it was the confirmation.
    if (renderer.entry === "choice") await confirm(r.candidateId!, labelOf(draft));
  };
  const labelOf = (d: Draft) => field.choices.filter((c) => (Array.isArray(d) ? d.includes(c.value) : d === c.value)).map((c) => c.label).join(", ");

  const hintId = field.help ? `${id}-help` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(" ");

  return (
    <div className="question">
      <Subject app={app} field={field} />
      <Heading ref={heading} id={`${id}-q`} tabIndex={-1} className="ask">
        {field.question}
        {!field.required && <span className="optional"> (optional)</span>}
      </Heading>
      {field.help && <p id={hintId} className="hint">{field.help}</p>}

      {!renderer || ["manual", "external", "unsupported"].includes(field.state) ? (
        <p><StatusPill state={field.state} /></p>
      ) : reviewing ? (
        <>
          {field.reviewReasons.map((r) => <p key={r} className="notice">{reviewReason[r]}</p>)}
          <p className="readback"><span>Your earlier answer</span><strong>{field.previous}</strong></p>
          <div className="actions">
            {canKeep && <button type="button" className="primary" disabled={app.busy} onClick={() => run({ type: "reaffirm", address: at }, `Kept: ${field.previous}`)}>Yes, this is still right</button>}
            <button type="button" className={canKeep ? "" : "primary"} onClick={() => { setDraft(canKeep ? start() : renderer.empty); setEditing(true); }}>{canKeep ? "Change it" : "Choose again"}</button>
          </div>
        </>
      ) : readBack ? (
        <>
          <p className="readback" role="status">
            <span>Is this right?</span>
            <strong>{field.pending!.display}</strong>
            {field.spellBack && <span className="spelled">{spelled(field.pending!.display)}</span>}
          </p>
          {field.confirmed !== null && <p className="hint">Your confirmed answer stays “{field.confirmed}” until you confirm this one.</p>}
          <div className="actions">
            <button type="button" className="primary" disabled={app.busy} onClick={() => confirm(field.pending!.candidateId, field.pending!.display)}>Yes, confirm</button>
            <button type="button" disabled={app.busy} onClick={() => { setDraft(start()); setEditing(true); }}>Change it</button>
            {field.confirmed !== null && <button type="button" disabled={app.busy} onClick={() => run({ type: "reject", address: at }, "Kept your confirmed answer")}>Keep “{field.confirmed}”</button>}
          </div>
        </>
      ) : (
        <form noValidate onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          {problem && <p className="notice">Your last answer can no longer be used. Please choose again.</p>}
          {renderer.Input({ id: `${id}-input`, spec, draft, onChange: (d) => { setDraft(d); setError(null); }, labelledBy: `${id}-q`, ...(describedBy ? { describedBy } : {}), invalid: error !== null })}
          <div className="actions">
            <button type="submit" className="primary" disabled={app.busy}>{renderer.entry === "typed" ? "Check my answer" : renderer.isEmpty(draft) ? "Confirm" : `Confirm: ${labelOf(draft)}`}</button>
            {(onCancel || editing) && <button type="button" onClick={() => { setError(null); if (editing) setEditing(false); else onCancel!(); }}>Cancel</button>}
          </div>
        </form>
      )}
      {error && <p id={errorId} className="problem" role="alert">{error}</p>}

      {renderer && field.confirmed === null && !["manual", "external", "unsupported"].includes(field.state) && (
        <div className="quiet">
          {field.state !== "deferred" && <button type="button" className="link" disabled={app.busy} onClick={() => run({ type: "set_aside", address: at, as: "deferred" }, "Skipped for now")}>Skip for now</button>}
          {!field.required && field.state !== "declined" && <button type="button" className="link" disabled={app.busy} onClick={() => run({ type: "set_aside", address: at, as: "declined" }, "Left blank")}>Leave this blank</button>}
          {field.notApplicableLabel && <button type="button" className="link" disabled={app.busy} onClick={() => run({ type: "mark_not_applicable", address: at }, "Marked as not applying")}>{field.notApplicableLabel}</button>}
        </div>
      )}
      {field.openIssues.map((t) => <p key={t} className="form-note"><strong>About the form:</strong> {t}</p>)}
      {field.printed && <p className="printed">Official form page {field.printed.page}, {field.printed.question}</p>}
    </div>
  );
}

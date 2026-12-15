"use client";

import { useState } from "react";
import type { RemovalImpact } from "@/core/form-engine";
import type { GroupView, PersonView, RecordView } from "@/core/application/view";
import { ConfirmDialog } from "./ConfirmDialog";
import { messages } from "./messages";
import type { Application } from "./use-application";

export const personText = (p: PersonView) => (p.name === null ? p.label : `${p.label} (Person ${p.number}${p.relationship ? `, ${p.relationship.toLowerCase()}` : ""})`);

/** Adds a record. A record that belongs to a person needs that person chosen here; nobody is preselected. */
export function AddRecord({ app, group, onAdded, onCancel }: { app: Application; group: GroupView; onAdded: (recordId: string) => void; onCancel?: () => void }) {
  const [person, setPerson] = useState("");
  const [error, setError] = useState<string | null>(null);
  const label = group.isPeople ? (group.missingTag ? "Add Person 1" : "Add a person") : `Add ${group.itemLabel}`;
  const add = async () => {
    if (group.needsPerson && !person) return setError(messages.PARENT_REQUIRED);
    const r = await app.run({ type: "add_record", groupId: group.groupId, ...(group.needsPerson ? { parentId: person } : {}), ...(group.addTag ? { tag: group.addTag } : {}) });
    if (!r.ok) return setError(messages[r.code]);
    setError(null);
    setPerson("");
    onAdded(r.recordId!);
  };
  return (
    <form onSubmit={(e) => { e.preventDefault(); void add(); }}>
      {group.needsPerson && (
        <fieldset>
          <legend>Who is this about?</legend>
          {group.people.length === 0 && <p className="hint">There is nobody to choose yet. Add people in Step 2 first.</p>}
          <div className="choices">
            {group.people.map((id) => (
              <label key={id} className="choice">
                <input type="radio" name={`person-${group.groupId}`} checked={person === id} onChange={() => { setPerson(id); setError(null); }} />
                <span>{personText(app.people.get(id)!)}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <div className="actions">
        <button type="submit" className="primary" disabled={app.busy}>{label}</button>
        {onCancel && <button type="button" onClick={onCancel}>Cancel</button>}
      </div>
      {error && <p className="problem" role="alert">{error}</p>}
    </form>
  );
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Removes a record. If anything would be affected, says exactly what and asks first. */
export function RemoveRecord({ app, record, name, onRemoved }: { app: Application; record: RecordView; name: string; onRemoved?: () => void }) {
  const [impact, setImpact] = useState<RemovalImpact | null>(null);
  const [error, setError] = useState<string | null>(null);
  const person = app.people.get(record.recordId);
  const remove = async () => {
    const r = await app.run({ type: "remove_record", recordId: record.recordId });
    setImpact(null);
    if (!r.ok) return setError(messages[r.code]);
    onRemoved?.();
  };
  const ask = async () => {
    try {
      const i = await app.previewRemoval(record.recordId);
      if (!i) return setError(messages.UNKNOWN_RECORD);
      const harmless = !person?.isPrimary && !i.confirmedAnswers && !i.pendingAnswers && !i.records.length && !i.references.length && !i.needReview.length && !i.reopenedLists.length;
      if (harmless) await remove();
      else setImpact(i);
    } catch {
      setError(messages.UNAVAILABLE);
    }
  };
  const answers = impact ? impact.confirmedAnswers + impact.pendingAnswers : 0;
  const elsewhere = impact ? new Set([...impact.needReview, ...impact.references.map((r) => r.address)].map((a) => `${a.recordId}/${a.fieldId}`)).size : 0;
  return (
    <>
      <button type="button" className="remove" disabled={app.busy} onClick={ask} aria-label={`Remove ${name}`}>Remove</button>
      {error && <p className="problem" role="alert">{error}</p>}
      {impact && (
        <ConfirmDialog title={`Remove ${name}?`} confirmLabel={`Remove ${name}`} cancelLabel="Keep" onCancel={() => setImpact(null)} onConfirm={remove}>
          <ul>
            {answers > 0 && <li>{count(answers, "answer")} will no longer be part of this application.</li>}
            {impact.records.length > 0 && <li>{count(impact.records.length, "linked item")} will go too: {[...new Set(impact.records.map((id) => app.groups.get(app.records.get(id)?.groupId ?? "")?.label.toLowerCase()).filter(Boolean))].join(", ")}.</li>}
            {elsewhere > 0 && <li>{count(elsewhere, "other answer")} will need another look.</li>}
            {person?.isPrimary && <li>The household must have a Person 1, so you will be asked to add one. Nobody else becomes Person 1 automatically.</li>}
            {!person?.isPrimary && impact.reopenedLists.length > 0 && <li>You will be asked to finish this list again: {impact.reopenedLists.map((g) => app.groups.get(g)?.label.toLowerCase()).join(", ")}.</li>}
          </ul>
        </ConfirmDialog>
      )}
    </>
  );
}

/** "Is there anyone else?" Adding and finishing are both deliberate. */
export function FinishList({ app, group, onAdd, onDone }: { app: Application; group: GroupView; onAdd: () => void; onDone: (said: string) => void }) {
  const [error, setError] = useState<string | null>(null);
  const set = async (status: "complete" | "deferred") => {
    const r = await app.run({ type: "set_collection", groupId: group.groupId, status });
    if (!r.ok) return setError(messages[r.code]);
    onDone(status === "complete" ? `${group.label}: finished` : `${group.label}: skipped for now`);
  };
  return (
    <>
      <div className="actions">
        <button type="button" className="primary" disabled={app.busy} onClick={() => set("complete")}>{group.isPeople ? "No, that's everyone" : "No, that's everything"}</button>
        <button type="button" disabled={app.busy} onClick={onAdd}>Yes, add another</button>
      </div>
      <div className="quiet"><button type="button" className="link" disabled={app.busy} onClick={() => set("deferred")}>I&apos;m not sure yet</button></div>
      {error && <p className="problem" role="alert">{error}</p>}
    </>
  );
}

"use client";

import { useContext, useState } from "react";
import type { GroupView } from "@/core/application/view";
import { Avatar } from "./Avatar";
import { FormContext } from "./FieldRow";
import { Icon } from "./Icon";
import { messages } from "./messages";
import type { Application } from "./use-application";

/** Chooses whose answers are shown. In Step 2 it also adds people. */
export function PeopleBar({ app, selected, allowEveryone, onSelect, group }: { app: Application; selected: string | null; allowEveryone: boolean; onSelect: (id: string | null) => void; group: GroupView | null }) {
  const { askingPersonId } = useContext(FormContext);
  const [error, setError] = useState<string | null>(null);
  const add = async () => {
    const r = await app.run({ type: "add_record", groupId: group!.groupId, ...(group!.addTag ? { tag: group!.addTag } : {}) });
    setError(r.ok ? null : messages[r.code]);
    if (r.ok) onSelect(r.recordId!);
  };
  return (
    <div className="people" role="group" aria-label="Household members">
      {allowEveryone && <button type="button" aria-pressed={selected === null} onClick={() => onSelect(null)}><strong>Everyone</strong></button>}
      {app.view.people.map((p) => (
        <button key={p.recordId} type="button" className={p.recordId === askingPersonId ? "asked-about" : ""} aria-pressed={selected === p.recordId} onClick={() => onSelect(p.recordId)}>
          <Avatar person={p} />
          <span className="who"><strong>{p.label}</strong>
          <span>{[p.name !== null && `Person ${p.number}`, p.relationship, p.open > 0 && `${p.open} open`].filter(Boolean).join(", ")}</span>
          {p.recordId === askingPersonId && <span className="asking-now"><Icon name="wave" size={16} />Asking now</span>}</span>
        </button>
      ))}
      {group && <button type="button" className="add" disabled={app.busy} onClick={add}>{group.missingTag ? "Add Person 1" : "Add a person"}</button>}
      {error && <p className="problem" role="alert">{error}</p>}
    </div>
  );
}

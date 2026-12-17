"use client";

import type { PersonView } from "@/core/application/view";
import { Avatar } from "./Avatar";
import { AddRecord, RemoveRecord } from "./RecordActions";
import { FinishPeople } from "./SectionScreen";
import type { Application } from "./use-application";

/** Everyone on the application. Whom a question is about is decided here and by the conversation, never guessed. */
export function HouseholdScreen({ app, askingPersonId, onEdit }: { app: Application; askingPersonId: string | null; onEdit: (p: PersonView) => void }) {
  const group = [...app.groups.values()].find((g) => g.isPeople);
  if (!group) return null;
  return (
    <section className="household" aria-labelledby="household-title">
      <header>
        <h2 id="household-title">Who&apos;s in the household?</h2>
        <p className="lead">Include everyone the form asks about, also people who don&apos;t want coverage.</p>
      </header>
      {app.view.people.length === 0 && <p>Nobody is listed yet. Start with Person 1: everyone else is listed by how they are related to them.</p>}
      <ul className="members">
        {app.view.people.map((p) => (
          <li key={p.recordId} className={p.recordId === askingPersonId ? "asking" : ""}>
            <Avatar person={p} large />
            <div className="member">
              <h3>{p.label}</h3>
              <p className="hint">{[p.name !== null && `Person ${p.number}`, p.relationship, p.open === 0 ? "no open questions" : p.open === 1 ? "1 open question" : `${p.open} open questions`].filter(Boolean).join(", ")}</p>
              {p.recordId === askingPersonId && <p className="asking-now">The assistant is asking about {p.label} now</p>}
            </div>
            <div className="actions">
              <button type="button" onClick={() => onEdit(p)} aria-label={`See and edit answers: ${p.label}`}>See and edit answers</button>
              <RemoveRecord app={app} record={app.records.get(p.recordId)!} name={p.label} />
            </div>
          </li>
        ))}
      </ul>
      <AddRecord app={app} group={group} onAdded={() => undefined} />
      {group.records.length > 0 && (group.status === "complete" ? <p className="hint">You said this list is finished. Adding someone opens it again.</p> : <div className="list-end"><p><strong>{group.morePrompt}</strong></p><FinishPeople app={app} group={group} /></div>)}
    </section>
  );
}

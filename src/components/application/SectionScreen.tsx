"use client";

import { useContext, useState } from "react";
import type { FieldView, GroupView, SectionView } from "@/core/application/view";
import { FieldRow, FormContext } from "./FieldRow";
import { messages } from "./messages";
import { PeopleBar } from "./PeopleBar";
import { AddRecord, FinishList, personText, RemoveRecord } from "./RecordActions";
import type { Application } from "./use-application";

const HIDDEN = ["undetermined", "not_applicable"];

/** Every question of one section, for checking and editing in any order. Its title is the button that opened it. */
export function SectionBody({ app, section, person, onPerson, focusKey }: { app: Application; section: SectionView; person: string | null; onPerson: (id: string | null) => void; focusKey: string | null }) {
  const supported = section.implementation === "implemented";
  const peopleGroup = section.groups.find((g) => g.isPeople);
  const byPerson = supported && section.groups.some((g) => g.needsPerson && g.applicability === "applicable");
  // Person forms always show one person; elsewhere "everyone" is possible.
  const chosen = person !== null && app.people.has(person) ? person : peopleGroup ? (app.view.people[0]?.recordId ?? null) : null;
  return (
    <>
      {section.applicability === "undetermined" && <p className="notice">We don&apos;t know yet whether this part is needed. It depends on other answers.</p>}
      {section.applicability === "not_applicable" && <p className="hint">This part isn&apos;t needed, based on your confirmed answers.</p>}
      {section.applicability === "applicable" && !supported && <Unsupported section={section} />}
      {section.applicability !== "not_applicable" && (
        <>
          <BatchConfirm app={app} section={section} />
          <Fields app={app} fields={section.fields} focusKey={focusKey} />
          {(peopleGroup || (byPerson && app.view.people.length > 1)) && <PeopleBar app={app} selected={chosen} allowEveryone={!peopleGroup} onSelect={onPerson} group={peopleGroup ?? null} />}
          {section.groups.filter((g) => g.applicability === "applicable").map((g) =>
            g.deliberateSelection ? (
              <PickPeople key={g.groupId} app={app} group={g} />
            ) : supported ? (
              <RecordGroup key={g.groupId} app={app} group={g} person={g.isPeople || g.needsPerson ? chosen : null} focusKey={focusKey} />
            ) : null,
          )}
        </>
      )}
    </>
  );
}

/** Parts this version does not collect. Nothing here can be typed in. */
function Unsupported({ section }: { section: SectionView }) {
  const manual = section.implementation === "manual_only";
  return (
    <div className="notice">
      <p>{manual ? <strong>This part is filled in by hand on the official form.</strong> : section.implementation === "informational" ? <strong>This part has nothing to fill in.</strong> : <strong>This part is needed, but it can&apos;t be filled in here yet.</strong>}</p>
      {manual && <p>It includes signatures or permissions that only a person can give. Nothing is signed or agreed to on this page.</p>}
      {section.notes && <p>{section.notes}</p>}
      {section.groups.length > 0 && <p>It asks about: {section.groups.map((g) => g.label.toLowerCase()).join("; ")}.</p>}
    </div>
  );
}

function Fields({ app, fields, focusKey }: { app: Application; fields: FieldView[]; focusKey: string | null }) {
  const waiting = fields.filter((f) => f.state === "undetermined");
  // "Doesn't apply" said by the person stays visible, so it can be changed.
  const shown = fields.filter((f) => !HIDDEN.includes(f.state) || f.statedNotApplicable);
  const skipped = fields.filter((f) => f.state === "not_applicable" && !shown.includes(f)).length;
  return (
    <>
      {shown.length > 0 && <ul className="rows">{shown.map((f) => <FieldRow key={`${f.key}:${f.key === focusKey}`} app={app} field={f} startOpen={f.key === focusKey} />)}</ul>}
      {waiting.length > 0 && (
        <details>
          <summary>{waiting.length === 1 ? "1 more question depends" : `${waiting.length} more questions depend`} on other answers</summary>
          <ul className="plain">{waiting.map((f) => <li key={f.key}>{f.question}{f.pending && " (has an answer waiting)"}</li>)}</ul>
        </details>
      )}
      {skipped > 0 && <p className="hint">{skipped === 1 ? "1 question doesn't apply" : `${skipped} questions don't apply`}, based on confirmed answers.</p>}
    </>
  );
}

function RecordGroup({ app, group, person, focusKey }: { app: Application; group: GroupView; person: string | null; focusKey: string | null }) {
  const [adding, setAdding] = useState(false);
  const records = group.records.filter((r) => person === null || r.recordId === person || r.parentId === person);
  return (
    <div className="group">
      {!group.isPeople && <h3>{group.label}</h3>}
      {records.map((r) => {
        const p = app.personOf(r.recordId);
        const what = r.fields.find((f) => f.confirmed !== null && ["text", "enum", "person_name"].includes(f.dataType))?.confirmed;
        const name = group.isPeople && p ? personText(p) : [p?.label, what ?? `${group.label.toLowerCase()} ${r.number}`].filter(Boolean).join(": ");
        return (
          <article key={r.recordId} className="record" aria-label={name}>
            <header>
              <h3>{name}</h3>
              <RemoveRecord app={app} record={r} name={name} />
            </header>
            <Fields app={app} fields={r.fields} focusKey={focusKey} />
          </article>
        );
      })}
      {!group.isPeople && records.length === 0 && <p className="hint">Nothing listed{person ? ` for ${app.people.get(person)!.label}` : ""} yet.</p>}
      {!group.isPeople && (adding ? <AddRecord app={app} group={group} onAdded={() => setAdding(false)} onCancel={() => setAdding(false)} /> : <div className="actions"><button type="button" onClick={() => setAdding(true)}>Add {group.itemLabel}</button></div>)}
      {!adding && group.records.length > 0 && (
        <div className="list-end">
          {group.status === "complete" ? <p className="hint">You said this list is finished. Adding to it opens it again.</p> : (
            <>
              <p><strong>{group.morePrompt}</strong></p>
              {group.isPeople ? <FinishPeople app={app} group={group} /> : <FinishList app={app} group={group} onAdd={() => setAdding(true)} onDone={() => undefined} />}
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** People are added from the bar above, so only "that's everyone" is needed here. */
export function FinishPeople({ app, group }: { app: Application; group: GroupView }) {
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <p className="hint">If so, use “Add a person”.</p>
      <div className="actions"><button type="button" disabled={app.busy} onClick={async () => { const r = await app.run({ type: "set_collection", groupId: group.groupId, status: "complete" }); setError(r.ok ? null : messages[r.code]); }}>No, that&apos;s everyone</button></div>
      {error && <p className="problem" role="alert">{error}</p>}
    </>
  );
}

/** The form doesn't say who is listed, so nobody is suggested: each person is picked or not. */
function PickPeople({ app, group }: { app: Application; group: GroupView }) {
  const [error, setError] = useState<string | null>(null);
  const toggle = async (id: string) => {
    const r = group.records.find((x) => x.parentId === id);
    const result = await app.run(r ? { type: "remove_record", recordId: r.recordId } : { type: "add_record", groupId: group.groupId, parentId: id });
    setError(result.ok ? null : messages[result.code]);
  };
  return (
    <fieldset className="group">
      <legend>Who should be listed in this part?</legend>
      <p className="hint">The form doesn&apos;t say who to list, so please choose. Nobody is chosen for you. The questions themselves can&apos;t be answered here yet.</p>
      <div className="choices">
        {group.people.map((id) => (
          <label key={id} className="choice">
            <input type="checkbox" disabled={app.busy} checked={group.records.some((r) => r.parentId === id)} onChange={() => toggle(id)} />
            <span>{personText(app.people.get(id)!)}</span>
          </label>
        ))}
      </div>
      {error && <p className="problem" role="alert">{error}</p>}
    </fieldset>
  );
}

/** Confirms several answers with one press, but only with every value in view. */
function BatchConfirm({ app, section }: { app: Application; section: SectionView }) {
  const [error, setError] = useState<string | null>(null);
  // Not next to the same read-back in the conversation. Each row can still be checked on its own.
  const { asking } = useContext(FormContext);
  const all = [...section.fields, ...section.groups.flatMap((g) => g.records.flatMap((r) => r.fields))];
  const pending = all.filter((f) => f.state === "pending");
  const again = all.filter((f) => f.state === "needs_review" && !f.reviewReasons.includes("INVALID_REFERENCE"));
  const runAll = async (items: FieldView[], kind: "confirm" | "reaffirm") => {
    for (const f of items) {
      const r = await app.run(kind === "confirm" ? { type: "confirm", address: f.address, candidateId: f.pending!.candidateId } : { type: "reaffirm", address: f.address });
      // Confirming one answer can make a later one stop applying; that is not an error.
      if (!r.ok && r.code !== "FIELD_NOT_APPLICABLE" && r.code !== "APPLICABILITY_UNDETERMINED" && r.code !== "NOTHING_TO_REVIEW") return setError(`${f.question} ${messages[r.code]}`);
    }
    setError(null);
  };
  const list = (title: string, items: FieldView[], kind: "confirm" | "reaffirm", button: string) =>
    items.length > 1 && (
      <div className="batch">
        <h3>{title}</h3>
        <dl>
          {items.map((f) => (
            <div key={f.key}>
              <dt>{app.personOf(f.address.recordId) && `${app.personOf(f.address.recordId)!.label}: `}{f.question}</dt>
              <dd>{f.pending?.display ?? f.previous}</dd>
            </div>
          ))}
        </dl>
        <div className="actions"><button type="button" className="primary" disabled={app.busy} onClick={() => runAll(items, kind)}>{button}</button></div>
      </div>
    );
  if (asking.length > 1) return null;
  return (
    <>
      {list(`${pending.length} answers waiting for you to confirm`, pending, "confirm", `These are all right. Confirm all ${pending.length}`)}
      {list(`${again.length} earlier answers to check again`, again, "reaffirm", `These are all still right. Keep all ${again.length}`)}
      {error && <p className="problem" role="alert">{error}</p>}
    </>
  );
}

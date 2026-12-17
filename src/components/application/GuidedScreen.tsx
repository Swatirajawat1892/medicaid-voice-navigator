"use client";

import { useState } from "react";
import type { StepView } from "@/core/application/view";
import { messages } from "./messages";
import { QuestionCard } from "./QuestionCard";
import { AddRecord, FinishList } from "./RecordActions";
import type { Application } from "./use-application";

/** One question at a time. The order, and which question comes next, come only from the engine's plan. */
export function GuidedScreen({ app, onReview }: { app: Application; onReview: () => void }) {
  /** Questions answered here, so "Back" can return to them. */
  const [answered, setAnswered] = useState<string[]>([]);
  const [back, setBack] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const step = app.view.steps[0];
  const backField = back === null ? undefined : app.fields.get(back);
  const current = backField ?? (step && "key" in step ? app.fields.get(step.key) : undefined);
  const sectionId = backField?.sectionId ?? step?.sectionId;
  const section = app.view.sections.find((s) => s.sectionId === sectionId);

  const done = (key: string | null) => (message: string) => {
    if (key) setAnswered((a) => [...a.filter((x) => x !== key), key]);
    setBack(null);
    setSaid(message);
  };
  // Only questions that still exist and still apply can be gone back to.
  const earlier = answered.filter((k) => k !== back && !["not_applicable", "undetermined"].includes(app.fields.get(k)?.state ?? "not_applicable"));
  const previous = back === null ? earlier.at(-1) : earlier[answered.slice(0, answered.indexOf(back)).filter((k) => earlier.includes(k)).length - 1];

  return (
    <section className="panel" aria-label="Current question">
      {section && <p className="where">{current && current.address.recordId === null ? <span /> : <span>{section.title}</span>}{section.required > 0 && <span>{section.confirmed} of {section.required} confirmed</span>}</p>}
      {current ? (
        <QuestionCard key={`${current.key}:${back !== null}`} app={app} field={current} onDone={done(current.key)} {...(back !== null ? { onCancel: () => setBack(null) } : {})} autoFocus={said !== "" || back !== null} />
      ) : step && "groupId" in step ? (
        <ListStep key={`${step.groupId}:${step.kind}:${app.view.revision}`} app={app} step={step} onDone={done(null)} />
      ) : (
        <div className="question">
          <h2 className="ask">That&apos;s every question we can ask right now.</h2>
          <p>Look at the review page for skipped questions and the parts that must be filled in by hand. This draft is not ready to submit.</p>
          <div className="actions"><button type="button" className="primary" onClick={onReview}>Go to review</button></div>
        </div>
      )}
      <div className="guided-foot">
        {previous && <button type="button" onClick={() => setBack(previous)}>Back to the previous answer</button>}
        {back !== null && <button type="button" onClick={() => setBack(null)}>Return to the current question</button>}
        <p className="said" role="status">{said}</p>
      </div>
    </section>
  );
}

function ListStep({ app, step, onDone }: { app: Application; step: Extract<StepView, { groupId: string }>; onDone: (said: string) => void }) {
  const [adding, setAdding] = useState(step.kind === "add_record");
  const [error, setError] = useState<string | null>(null);
  const group = app.groups.get(step.groupId)!;
  const later = async () => {
    const r = await app.run({ type: "set_collection", groupId: group.groupId, status: "deferred" });
    if (r.ok) onDone(`${group.label}: skipped for now`);
    else setError(messages[r.code]);
  };
  const heading = step.tag ? "Who should be listed first in the household?" : step.kind === "more_records" ? step.text : `Let's add ${group.itemLabel}.`;
  return (
    <div className="question">
      <p className="subject">{group.label}</p>
      <h2 className="ask">{heading}</h2>
      {step.tag && <p className="hint">The form calls this person “Person 1”. Everyone else is listed by how they are related to them. Add them now; their name comes next.</p>}
      {step.missingOptions.length > 0 && <p className="notice">You chose these, but they aren&apos;t listed yet: <strong>{step.missingOptions.join(", ")}</strong></p>}
      {group.records.length > 0 && (
        <ul className="listed">
          {group.records.map((r) => {
            const p = app.personOf(r.recordId);
            return <li key={r.recordId}>{p ? p.label : `Number ${r.number}`}{!group.isPeople && r.fields.find((f) => f.confirmed !== null) ? `: ${r.fields.find((f) => f.confirmed !== null)!.confirmed}` : ""}</li>;
          })}
        </ul>
      )}
      {adding ? (
        <>
          <AddRecord app={app} group={group} onAdded={() => onDone(`Added to ${group.label.toLowerCase()}`)} {...(step.kind === "more_records" ? { onCancel: () => setAdding(false) } : {})} />
          {step.kind === "add_record" && <div className="quiet"><button type="button" className="link" disabled={app.busy} onClick={later}>Skip for now</button></div>}
        </>
      ) : (
        <FinishList app={app} group={group} onAdd={() => setAdding(true)} onDone={onDone} />
      )}
      {error && <p className="problem" role="alert">{error}</p>}
    </div>
  );
}

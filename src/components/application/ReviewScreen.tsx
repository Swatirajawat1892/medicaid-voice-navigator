"use client";

import type { FieldView, SectionView } from "@/core/application/view";
import type { FieldState } from "@/core/form-engine";
import { StatusPill } from "./StatusPill";
import type { Application } from "./use-application";

const TODO: { state: FieldState; title: string }[] = [
  { state: "pending", title: "Waiting for you to confirm" },
  { state: "needs_review", title: "Please check again" },
  { state: "needs_clarification", title: "Needs a clearer answer" },
  { state: "unanswered", title: "Not answered yet" },
  { state: "deferred", title: "Skipped for now" },
];

const allFields = (s: SectionView) => [...s.fields, ...s.groups.flatMap((g) => g.records.flatMap((r) => r.fields))];

export function ReviewScreen({ app, onEdit, onSection }: { app: Application; onEdit: (f: FieldView) => void; onSection: (id: string) => void }) {
  const { view } = app;
  const fields = view.sections.flatMap(allFields);
  const who = (f: FieldView) => app.personOf(f.address.recordId)?.label ?? null;
  const ask = (f: FieldView) => <>{who(f) && <strong>{who(f)}: </strong>}{f.question}{!f.required && !["manual", "external", "unsupported"].includes(f.state) && <span className="optional"> (optional)</span>}</>;
  const openLists = view.sections.flatMap((s) => s.groups).filter((g) => g.implementation === "implemented" && g.applicability === "applicable" && g.status !== "complete");
  const undetermined = fields.filter((f) => f.state === "undetermined").length;
  const byHand = fields.filter((f) => ["manual", "external", "unsupported"].includes(f.state));
  const otherParts = view.sections.filter((s) => s.applicability !== "not_applicable" && !["implemented", "informational"].includes(s.implementation));
  const handSections = view.sections.filter((s) => s.implementation === "implemented");
  // One entry per issue, saying where it is printed and whom it concerns.
  const issues = new Map<string, Set<string>>();
  for (const f of fields) {
    const where = [f.printed && `page ${f.printed.page}, ${f.printed.question}`, who(f)].filter(Boolean).join(", ");
    for (const t of f.openIssues) issues.set(t, (issues.get(t) ?? new Set<string>()).add(where));
  }

  return (
    <section className="review" aria-labelledby="review-title">
      <header>
      <h2 id="review-title">Review your answers</h2>
      <p className="lead">{view.progress.confirmed} of {view.progress.required} required questions known so far are confirmed.</p>
      <p className="notice"><strong>This is an unfinished draft. It is not ready to submit.</strong> It can&apos;t be signed or sent from here, and nothing here decides whether anyone qualifies.</p>

      </header>
      <div className="review-todo">
      <h3>Still to do</h3>
      {TODO.map(({ state, title }) => {
        const items = fields.filter((f) => f.state === state);
        return items.length > 0 && (
          <details key={state} open={items.length <= 8}>
            <summary>{title} ({items.length})</summary>
            <ul className="rows">
              {items.map((f) => (
                <li key={f.key} className="row">
                  <div className="row-text"><span className="row-q">{ask(f)}</span>{(f.pending ?? f.previous) !== null && <span className="row-a">{f.pending?.display ?? f.previous}</span>}</div>
                  <StatusPill state={f.state} />
                  <button type="button" aria-label={`Open: ${f.question}`} onClick={() => onEdit(f)}>Open</button>
                </li>
              ))}
            </ul>
          </details>
        );
      })}
      {openLists.length > 0 && (
        <details open>
          <summary>Lists to finish ({openLists.length})</summary>
          <ul className="rows">
            {openLists.map((g) => (
              <li key={g.groupId} className="row">
                <div className="row-text"><span className="row-q">{g.label}</span><span className="hint">{g.missingTag ? "Person 1 is missing" : g.records.length === 0 ? "Nothing listed yet" : `${g.records.length} listed${g.status === "deferred" ? ", skipped for now" : ""}`}</span></div>
                <button type="button" aria-label={`Open: ${g.label}`} onClick={() => onSection(g.sectionId)}>Open</button>
              </li>
            ))}
          </ul>
        </details>
      )}
      {undetermined > 0 && <p className="hint">{undetermined === 1 ? "1 more question" : `${undetermined} more questions`} may apply, depending on your other answers.</p>}

      <h3>To complete outside this page</h3>
      <ul className="rows">
        {otherParts.map((s) => (
          <li key={s.sectionId} className="row">
            <div className="row-text">
              <span className="row-q">{s.title}</span>
              <span className="hint">{s.applicability === "undetermined" ? "May be needed, depending on other answers. " : ""}{s.implementation === "manual_only" ? "Filled in and signed by hand." : "Can't be filled in here yet."}</span>
            </div>
            <StatusPill state={s.implementation === "manual_only" ? "manual" : "unsupported"} />
            <button type="button" aria-label={`Open: ${s.title}`} onClick={() => onSection(s.sectionId)}>Open</button>
          </li>
        ))}
        {byHand.filter((f) => handSections.some((s) => s.sectionId === f.sectionId)).map((f) => (
          <li key={f.key} className="row">
            <div className="row-text"><span className="row-q">{ask(f)}</span></div>
            <StatusPill state={f.state} />
          </li>
        ))}
      </ul>

      {issues.size > 0 && (
        <>
          <h3>Unclear on the official form</h3>
          <p className="hint">These need an answer from the agency. Until then, the related answers are not final.</p>
          <ul className="plain">{[...issues].map(([t, names]) => <li key={t}>{t}{[...names].some(Boolean) && <span className="hint"> ({[...names].filter(Boolean).join("; ")})</span>}</li>)}</ul>
        </>
      )}

      </div>
      <div className="review-answers">
      <h3>Confirmed answers</h3>
      {view.sections.map((s) => {
        const items = allFields(s).filter((f) => f.confirmed !== null || f.state === "declined");
        return items.length > 0 && (
          <details key={s.sectionId}>
            <summary>{s.title} ({items.length})</summary>
            <ul className="rows">
              {items.map((f) => (
                <li key={f.key} className="row">
                  <div className="row-text"><span className="row-q">{ask(f)}</span>{f.confirmed !== null && <span className="row-a">{f.confirmed}</span>}</div>
                  {f.state !== "confirmed" && <StatusPill state={f.state} />}
                  <button type="button" aria-label={`Change: ${f.question}`} onClick={() => onEdit(f)}>Change</button>
                </li>
              ))}
            </ul>
          </details>
        );
      })}
      {view.inactive.length > 0 && (
        <details>
          <summary>Earlier answers that are no longer used ({view.inactive.length})</summary>
          <ul className="plain">{view.inactive.map((x, i) => <li key={i}>{x.label}: {x.value} ({{ not_applicable: "no longer applies", record_removed: "removed", replaced: "changed" }[x.reason]})</li>)}</ul>
        </details>
      )}
      </div>
    </section>
  );
}

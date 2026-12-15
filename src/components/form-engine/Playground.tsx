"use client";

import { useMemo, useState } from "react";
import {
  addRecord, allAddresses, type AnswerResult, answerKey, calculateProgress, confirmAnswer, createEvaluator, createFormState, displayValue, type FieldAddress, fieldState, type FormState,
  getAnswer, markNotApplicable, nextQuestion, projectReview, proposeAnswer, questionText, recordLabel, rejectCandidate, removeRecord, setAside, setCollection, sourceFor, type TraceNode,
} from "@/core/form-engine";
import { ohioMedicaidRegistry as registry } from "@forms/ohio-medicaid/2025-11";
import { syntheticHousehold, SYNTHETIC_AS_OF } from "@forms/ohio-medicaid/2025-11/synthetic-application";
import { AnswerInput } from "./AnswerInput";

const tone = { applicable: "ok", undetermined: "warn", not_applicable: "" } as const;
const words = (s: string) => s.replaceAll("_", " ");

function Trace({ node }: { node: TraceNode }) {
  return (
    <li>
      <span className={`chip ${node.result === "true" ? "ok" : node.result === "unknown" ? "warn" : ""}`}>{node.result}</span> <strong>{node.op}</strong> {node.detail}
      {node.children.length > 0 && <ul className="trace">{node.children.map((c, i) => <Trace key={i} node={c} />)}</ul>}
    </li>
  );
}

export function Playground() {
  const [state, setState] = useState<FormState>(() => syntheticHousehold().scenario.state);
  const [section, setSection] = useState("step_2");
  const [selected, setSelected] = useState<FieldAddress | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  // Everything below is derived by the engine from `state`.
  const view = useMemo(() => {
    const evaluator = createEvaluator(registry, state);
    return { evaluator, next: nextQuestion(registry, state), progress: calculateProgress(registry, state), review: projectReview(registry, state), addresses: allAddresses(registry, state) };
  }, [state]);
  const { evaluator, next, progress, review } = view;

  const current = selected ?? (next && "address" in next ? next.address : null);
  const inSection = view.addresses.filter((a) => registry.field(a.fieldId)!.section === section);
  const by = (status: string) => inSection.filter((a) => evaluator.field(a) === status);
  const groups = registry.form.groups.filter((g) => g.section === section);
  const who = (a: FieldAddress) => (a.recordId ? `${recordLabel(registry, state, a.recordId)} · ${a.recordId}` : "application");

  const apply = (r: AnswerResult, done: string) => {
    if (!r.ok) return setMessage(`Refused: ${r.code}${r.needsClarification ? " (ask for clarification)" : ""}`);
    setState(r.state);
    const n = r.changes.length;
    setMessage(n ? `${done}. ${n} question${n === 1 ? "" : "s"} changed applicability.` : `${done}.`);
  };
  const goNext = (r: AnswerResult, done: string) => {
    apply(r, done);
    if (r.ok) setSelected(null);
  };
  const load = (s: FormState) => {
    setState(s);
    setSelected(null);
    setMessage(null);
  };

  const list = (title: string, items: FieldAddress[], open: boolean) => (
    <details open={open}>
      <summary>
        {title} ({items.length})
      </summary>
      <div className="scroll tall">
        <table className="mini">
          <tbody>
            {items.map((a) => {
              const f = registry.field(a.fieldId)!;
              const ans = getAnswer(state, a);
              const source = sourceFor(registry, state, a);
              const value = ans.candidate ?? ans.confirmed;
              return (
                <tr key={answerKey(a)} className={current && answerKey(current) === answerKey(a) ? "current" : ""}>
                  <td>
                    <button className="link" onClick={() => setSelected(a)}>
                      {a.fieldId}
                    </button>
                  </td>
                  <td>{source ? `p${source.page} ${source.question}` : "engine"}</td>
                  <td>{who(a)}</td>
                  <td>{ans.status}</td>
                  <td>{value ? displayValue(registry, state, f, value.value) : "—"}</td>
                  <td>{f.implementation === "implemented" ? "" : words(f.implementation)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </details>
  );

  const field = current && registry.field(current.fieldId)!;
  const answer = current && getAnswer(state, current);
  const explained = current && evaluator.explain(current);
  const source = current && sourceFor(registry, state, current);

  return (
    <div className="stack fe">
      <div className="controls">
        <button onClick={() => load(syntheticHousehold().scenario.state)}>Load synthetic household</button>
        <button onClick={() => load(createFormState(registry))}>Start empty</button>
        <span className="note inline">
          {registry.form.fields.length} field definitions · {registry.form.groups.length} repeatable groups · schema {registry.form.schemaVersion} · revision {state.revision}
        </span>
      </div>

      <div className="grid">
        <div className="stack">
          <section className="card">
            <h2>{selected ? "Selected question" : "Current question"}</h2>
            {next && !("address" in next) && !selected && (
              <>
                <p className="ask">{next.text}</p>
                {next.kind === "add_record" && next.missingOptions.length > 0 && <p className="note">Chosen but not listed yet: {next.missingOptions.map(words).join(", ")}</p>}
                <div className="controls">
                  <button onClick={() => setSection(next.section)}>Show {registry.group(next.groupId)!.label.toLowerCase()}</button>
                  {next.kind === "more_records" && (
                    <button
                      className="primary"
                      onClick={() => {
                        const r = setCollection(registry, state, next.groupId, "complete");
                        if (r.ok) setState(r.state);
                        setMessage(r.ok ? "List marked complete." : `Refused: ${r.code}`);
                      }}
                    >
                      No more
                    </button>
                  )}
                </div>
              </>
            )}
            {!next && !selected && <p className="ask">No open questions the engine can ask. See the progress panel for what people still need to complete.</p>}
            {field && current && answer && explained && (
              <>
                <p className="ask">{questionText(registry, state, current)}</p>
                <div className="chips">
                  <span className={`chip ${tone[explained.applicability]}`}>{words(explained.applicability)}</span>
                  <span className="chip">{words(fieldState(registry, state, current, evaluator))}</span>
                  <span className="chip">{words(field.collectionMode)}</span>
                  <span className="chip">{who(current)}</span>
                </div>
                <dl className="vals">
                  <dt>Field</dt>
                  <dd>
                    <code>{field.id}</code> ({words(field.dataType)})
                  </dd>
                  <dt>Printed as</dt>
                  <dd>{source ? `“${source.label}”, page ${source.page}, ${source.question}${source.variant ? ` (${words(source.variant)})` : ""}` : "Not on the form (engine question)"}</dd>
                  <dt>Confirmed</dt>
                  <dd>{answer.confirmed ? displayValue(registry, state, field, answer.confirmed.value) : "—"}</dd>
                  {answer.candidate && (
                    <>
                      <dt>Pending</dt>
                      <dd>{displayValue(registry, state, field, answer.candidate.value)}</dd>
                    </>
                  )}
                  {field.help && (
                    <>
                      <dt>Help</dt>
                      <dd>{field.help}</dd>
                    </>
                  )}
                </dl>
                {field.reviewNotes?.map((n) => (
                  <p key={n} className="note">{n}</p>
                ))}
                {field.collectionMode === "conversational" || field.collectionMode === "external_party" ? (
                  <div className="stack" style={{ marginTop: 12 }}>
                    <AnswerInput key={answerKey(current)} field={field} state={state} onPropose={(raw) => apply(proposeAnswer(registry, state, current, raw, { provenance: { source: "developer_test" }, asOf: SYNTHETIC_AS_OF }), "Proposed, not confirmed")} />
                    <div className="controls">
                      {answer.candidate && (
                        <>
                          <button className="primary" onClick={() => goNext(confirmAnswer(registry, state, current, answer.candidate!.candidateId, { asOf: SYNTHETIC_AS_OF }), "Confirmed")}>Confirm pending</button>
                          <button onClick={() => apply(rejectCandidate(registry, state, current), "Pending value dropped")}>Reject pending</button>
                        </>
                      )}
                      <button onClick={() => goNext(setAside(registry, state, current, "deferred"), "Deferred")}>I don&apos;t know yet</button>
                      <button onClick={() => goNext(setAside(registry, state, current, "declined"), "Declined")}>Prefer not to say</button>
                      {field.statedPrecondition && <button onClick={() => goNext(markNotApplicable(registry, state, current), "Marked not applicable")}>{field.statedPrecondition}</button>}
                      {selected && <button onClick={() => setSelected(null)}>Back to current question</button>}
                    </div>
                  </div>
                ) : (
                  <p className="note">Completed by a person on the form. The engine stores no value.</p>
                )}
              </>
            )}
            {message && <p className="note" role="status">{message}</p>}
          </section>

          <section className="card">
            <h2>Rule trace</h2>
            {explained ? <ul className="trace">{explained.trace.map((t, i) => <Trace key={i} node={t} />)}</ul> : <div className="empty">Choose a field to see why it applies.</div>}
          </section>

          <section className="card">
            <h2>Form section</h2>
            <select aria-label="Form section" value={section} onChange={(e) => setSection(e.target.value)}>
              {registry.sections.all.map((s) => (
                <option key={s.id} value={s.id}>{s.title}</option>
              ))}
            </select>
            <p className="note">
              {registry.sections.get(section)!.pages.length ? `Pages ${registry.sections.get(section)!.pages.join(", ")}. ` : ""}
              {words(registry.sections.get(section)!.implementation)}. {registry.sections.get(section)!.notes}
            </p>
            {groups.map((g) => (
              <Records key={g.id} groupId={g.id} state={state} onChange={setState} onMessage={setMessage} />
            ))}
            <div className="stack" style={{ marginTop: 12 }}>
              {list("Applicable", by("applicable"), true)}
              {list("Undetermined: waiting for another answer", by("undetermined"), false)}
              {list("Skipped: does not apply", by("not_applicable"), false)}
            </div>
          </section>
        </div>

        <div className="stack">
          <section className="card">
            <h2>Appendices</h2>
            <div className="chips">
              {registry.sections.all
                .filter((s) => s.id.startsWith("appendix_"))
                .map((s) => (
                  <button key={s.id} className={`chip ${tone[evaluator.section(s.id)]}`} title={s.title} onClick={() => setSection(s.id)}>
                    {s.title.split(":")[0]}: {words(evaluator.section(s.id))}
                  </button>
                ))}
            </div>
          </section>

          <section className="card">
            <h2>Progress</h2>
            <p>
              {progress.confirmed} of {progress.required} known required answers confirmed
              {progress.percentOfKnownRequired !== null && ` (${progress.percentOfKnownRequired}%)`}. {progress.complete ? "Complete." : "Not complete."}
            </p>
            <div className="scroll tall">
              <table className="mini">
                <thead>
                  <tr><th>section</th><th>done</th><th>missing</th><th>pending</th><th>deferred</th><th>undecided</th><th>inactive</th><th>not collected here</th></tr>
                </thead>
                <tbody>
                  {progress.sections.map((s) => (
                    <tr key={s.sectionId}>
                      <td>{words(s.sectionId)}</td>
                      <td>{s.confirmed}/{s.required}</td>
                      <td>{s.missing.length}</td>
                      <td>{s.pending.length}</td>
                      <td>{s.deferred.length + s.declined.length}</td>
                      <td>{s.undetermined.length}</td>
                      <td>{s.inactive}</td>
                      <td>{s.applicability === "not_applicable" ? "does not apply" : s.implementation !== "implemented" && s.implementation !== "informational" ? `${words(s.implementation)} (${words(s.applicability)})` : s.unsupported.length || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="card">
            <h2>Kept but inactive answers</h2>
            {review.inactive.length === 0 ? <div className="empty">None.</div> : (
              <ul className="trace">
                {review.inactive.map((x, i) => (
                  <li key={i}><code>{answerKey(x.address)}</code> {x.value} ({words(x.reason)})</li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

function Records({ groupId, state, onChange, onMessage }: { groupId: string; state: FormState; onChange: (s: FormState) => void; onMessage: (m: string) => void }) {
  const g = registry.group(groupId)!;
  const evaluator = createEvaluator(registry, state);
  const records = Object.values(state.records).filter((r) => r.groupId === groupId && !r.removed);
  const parents = g.parent ? Object.values(state.records).filter((r) => r.groupId === g.parent && !r.removed) : [];
  const add = (opts: { parentId?: string; tag?: string }) => {
    const r = addRecord(registry, state, { groupId, ...opts });
    if (r.ok) onChange(r.state);
    onMessage(r.ok ? `Added ${r.recordId}.` : `Refused: ${r.code}`);
  };
  return (
    <div className="records">
      <strong>{g.label}</strong> <span className={`chip ${tone[evaluator.group(groupId)]}`}>{words(evaluator.group(groupId))}</span>{" "}
      <span className="note inline">list {state.collections[groupId] ?? "open"}, {g.physicalCapacity} printed on the form</span>
      <div className="controls">
        {records.map((r) => (
          <span key={r.recordId} className="chip">
            {r.recordId} {recordLabel(registry, state, r.recordId)}
            <button
              className="link"
              aria-label={`Remove ${r.recordId}`}
              onClick={() => {
                const x = removeRecord(registry, state, r.recordId);
                if (x.ok) onChange(x.state);
                onMessage(x.ok ? `Removed ${r.recordId}; its answers are kept.` : `Refused: ${x.code}`);
              }}
            >
              ×
            </button>
          </span>
        ))}
        {g.parent
          ? parents.map((p) => <button key={p.recordId} onClick={() => add({ parentId: p.recordId })}>Add for {recordLabel(registry, state, p.recordId)}</button>)
          : (g.tags ?? [undefined]).map((t) => <button key={t ?? "one"} onClick={() => add(t ? { tag: t } : {})}>Add{t ? ` ${words(t)}` : ""}</button>)}
        <button
          onClick={() => {
            const r = setCollection(registry, state, groupId, "complete");
            if (r.ok) onChange(r.state);
            onMessage(r.ok ? "List marked complete." : `Refused: ${r.code}`);
          }}
        >
          No more
        </button>
      </div>
    </div>
  );
}

"use client";

import { useState } from "react";
import { activeRecords, type FieldDef, type FormState, recordLabel } from "@/core/form-engine";
import { ohioMedicaidRegistry as registry } from "@forms/ohio-medicaid/2025-11";

const ADDRESS_PARTS = [["line1", "Street"], ["unit", "Unit"], ["city", "City"], ["state", "State"], ["zip", "Zip"], ["county", "County"]] as const;

/** Collects raw input only. Normalizing and validating is the engine's job. Remount (key) per field to reset. */
export function AnswerInput({ field, state, onPropose }: { field: FieldDef; state: FormState; onPropose: (raw: unknown) => void }) {
  const [text, setText] = useState("");
  const [basis, setBasis] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [parts, setParts] = useState<Record<string, string>>({});

  const choices =
    field.dataType === "record_refs"
      ? activeRecords(state, field.validation.refGroup!).map((r) => ({ value: r.recordId, label: `${recordLabel(registry, state, r.recordId)} (${r.recordId})` }))
      : (field.options ?? []).map((o) => ({ value: o.value, label: o.printedOnForm ? o.label : `${o.label} (not printed on the form)` }));
  const multiple = field.dataType === "multi_select" || field.dataType === "record_refs";

  const raw = () => {
    if (multiple) return picked;
    if (field.dataType === "address") return parts;
    if (field.validation.moneyBasis) return { amount: text, basis };
    return text;
  };

  return (
    <form
      className="controls"
      onSubmit={(e) => {
        e.preventDefault();
        onPropose(raw());
      }}
    >
      {multiple ? (
        choices.map((c) => (
          <label key={c.value} className="pick">
            <input type="checkbox" checked={picked.includes(c.value)} onChange={(e) => setPicked(e.target.checked ? [...picked, c.value] : picked.filter((x) => x !== c.value))} /> {c.label}
          </label>
        ))
      ) : field.dataType === "address" ? (
        ADDRESS_PARTS.map(([k, label]) => <input key={k} aria-label={label} placeholder={label} size={k === "line1" ? 22 : 9} value={parts[k] ?? ""} onChange={(e) => setParts({ ...parts, [k]: e.target.value })} />)
      ) : field.dataType === "enum" || field.dataType === "boolean" ? (
        <select aria-label="Answer" value={text} onChange={(e) => setText(e.target.value)}>
          <option value="">Choose…</option>
          {(field.dataType === "boolean" ? [{ value: "yes", label: "Yes" }, { value: "no", label: "No" }] : choices).map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
      ) : (
        <input aria-label="Answer" placeholder={field.dataType === "date" ? "mm/dd/yyyy" : `Type a ${field.dataType.replace("_", " ")}`} value={text} onChange={(e) => setText(e.target.value)} />
      )}
      {field.validation.moneyBasis && (
        <select aria-label="Gross or net" value={basis} onChange={(e) => setBasis(e.target.value)}>
          <option value="">Gross or net not said</option>
          <option value="gross">Gross (before taxes)</option>
          <option value="net">Net (take-home)</option>
        </select>
      )}
      <button type="submit" className="primary">Propose</button>
    </form>
  );
}

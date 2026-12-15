"use client";

import { useId, useState } from "react";
import { createEvaluator, type FieldDef, type FormState, recordLabel, referenceChoices } from "@/core/form-engine";
import { ohioMedicaidRegistry as registry } from "@forms/ohio-medicaid/2025-11";
import { type Draft, type InputSpec, renderers } from "./field-renderers";

function specOf(field: FieldDef, state: FormState): InputSpec {
  return {
    dataType: field.dataType,
    choices:
      field.dataType === "record_refs"
        ? referenceChoices(registry, state, field, createEvaluator(registry, state)).map((id) => ({ value: id, label: `${recordLabel(registry, state, id)} (${id})` }))
        : field.dataType === "boolean"
          ? [{ value: "yes", label: "Yes" }, { value: "no", label: "No" }]
          : (field.options ?? []).map((o) => ({ value: o.value, label: o.printedOnForm ? o.label : `${o.label} (not printed on the form)` })),
    grossOnly: field.validation.moneyBasis === "gross",
    partialDate: field.validation.datePrecision === "partial",
    exclusive: (field.options ?? []).filter((o) => o.exclusive).map((o) => o.value),
    maxLength: null, // The playground lets the engine refuse long values.
  };
}

/** Playground input. Uses the same renderers as the application. Remount (key) per field to reset. */
export function AnswerInput({ field, state, onPropose }: { field: FieldDef; state: FormState; onPropose: (raw: unknown) => void }) {
  const id = useId();
  const renderer = renderers[field.dataType];
  const [draft, setDraft] = useState<Draft>(renderer?.empty ?? "");
  if (!renderer) return null;
  const spec = specOf(field, state);
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        onPropose(renderer.toRaw(draft, spec));
      }}
    >
      <span id={`${id}-label`} className="note">Answer</span>
      {renderer.Input({ id, spec, draft, onChange: setDraft, labelledBy: `${id}-label`, invalid: false })}
      <button type="submit" className="primary">Propose</button>
    </form>
  );
}

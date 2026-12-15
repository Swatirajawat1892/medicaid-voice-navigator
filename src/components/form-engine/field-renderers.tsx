"use client";

import type { ReactNode } from "react";
import type { AddressValue, FieldDef, FieldValue, MoneyValue } from "@/core/form-engine";

/**
 * One renderer per data type, shared by the patient application and the
 * developer playground. A renderer only collects raw input: normalizing,
 * validating and deciding what may be stored is the engine's job.
 */
export interface InputSpec {
  dataType: FieldDef["dataType"];
  choices: { value: string; label: string }[];
  grossOnly: boolean;
  partialDate: boolean;
  /** Options that cannot be combined with others. */
  exclusive: string[];
  maxLength: number | null;
}
export type Draft = string | string[] | Record<string, string>;

interface InputProps {
  id: string;
  spec: InputSpec;
  draft: Draft;
  onChange: (d: Draft) => void;
  /** Accessible name and description of the question. */
  labelledBy: string;
  describedBy?: string;
  invalid: boolean;
}
export interface Renderer {
  empty: Draft;
  isEmpty: (d: Draft) => boolean;
  fromValue: (v: FieldValue) => Draft;
  toRaw: (d: Draft, spec: InputSpec) => unknown;
  /** choice: picked from printed options. typed: free input, so it is read back before confirming. */
  entry: "choice" | "typed";
  Input: (p: InputProps) => ReactNode;
}

const aria = (p: InputProps) => ({ "aria-labelledby": p.labelledBy, ...(p.describedBy ? { "aria-describedby": p.describedBy } : {}), ...(p.invalid ? { "aria-invalid": true } : {}) });

function textRenderer(attrs: { inputMode?: "text" | "numeric" | "decimal" | "tel" | "email"; placeholder?: string; narrow?: boolean; fromValue?: (v: FieldValue) => string } = {}): Renderer {
  return {
    empty: "", entry: "typed",
    isEmpty: (d) => (d as string).trim() === "",
    fromValue: attrs.fromValue ?? String,
    toRaw: (d) => d,
    // Autofill stays off: it would offer the user's real details in a synthetic demo.
    Input: (p) => <input id={p.id} className={attrs.narrow ? "narrow" : undefined} type="text" inputMode={attrs.inputMode ?? "text"} autoComplete="off" placeholder={attrs.placeholder} maxLength={p.spec.maxLength ?? undefined} value={p.draft as string} onChange={(e) => p.onChange(e.target.value)} {...aria(p)} />,
  };
}

const usDate = (v: FieldValue) => {
  const [y, m, d] = String(v).split("-");
  return d ? `${m}/${d}/${y}` : m ? `${m}/${y}` : y!;
};
const dateText = textRenderer({ inputMode: "numeric", placeholder: "mm/dd/yyyy", narrow: true, fromValue: usDate });
const dateInput: Renderer = {
  ...dateText,
  Input: (p) => (
    <>
      {dateText.Input(p)}
      {p.spec.partialDate && <p className="hint">If you don&apos;t know the exact day, the month and year (mm/yyyy) or just the year is fine.</p>}
    </>
  ),
};

const single: Renderer = {
  empty: "", entry: "choice",
  isEmpty: (d) => d === "",
  fromValue: (v) => (v === true ? "yes" : v === false ? "no" : String(v)),
  toRaw: (d) => d,
  Input: (p) => (
    <div className={`choices ${p.spec.choices.length > 4 ? "many" : ""}`} role="radiogroup" {...aria(p)}>
      {p.spec.choices.map((c) => (
        <label key={c.value} className="choice">
          <input type="radio" name={p.id} checked={p.draft === c.value} onChange={() => p.onChange(c.value)} />
          <span>{c.label}</span>
        </label>
      ))}
    </div>
  ),
};

const multiple: Renderer = {
  empty: [], entry: "choice",
  isEmpty: (d) => d.length === 0,
  fromValue: (v) => [...(v as string[])],
  toRaw: (d) => d,
  Input: (p) => {
    const picked = p.draft as string[];
    const toggle = (v: string) => {
      if (picked.includes(v)) return picked.filter((x) => x !== v);
      return p.spec.exclusive.includes(v) ? [v] : [...picked.filter((x) => !p.spec.exclusive.includes(x)), v];
    };
    if (p.spec.choices.length === 0) return <p className="hint">There is nobody to choose for this question yet.</p>;
    return (
      <div className={`choices ${p.spec.choices.length > 4 ? "many" : ""}`} role="group" {...aria(p)}>
        {p.spec.choices.map((c) => (
          <label key={c.value} className="choice">
            <input type="checkbox" checked={picked.includes(c.value)} onChange={() => p.onChange(toggle(c.value))} />
            <span>{c.label}</span>
          </label>
        ))}
      </div>
    );
  },
};

const money: Renderer = {
  empty: { amount: "", basis: "" }, entry: "typed",
  isEmpty: (d) => !(d as Record<string, string>).amount?.trim(),
  fromValue: (v) => ({ amount: ((v as MoneyValue).cents / 100).toFixed(2), basis: (v as MoneyValue).basis ?? "" }),
  toRaw: (d, spec) => (spec.grossOnly ? d : (d as Record<string, string>).amount),
  Input: (p) => {
    const d = p.draft as Record<string, string>;
    return (
      <>
        <div className="money">
          <span aria-hidden="true">$</span>
          <input id={p.id} className="narrow" type="text" inputMode="decimal" autoComplete="off" placeholder="0.00" value={d.amount} onChange={(e) => p.onChange({ ...d, amount: e.target.value })} {...aria(p)} />
        </div>
        {p.spec.grossOnly && (
          <div className="choices" role="radiogroup" aria-label="Is this amount before or after taxes?">
            {[["gross", "Before taxes (gross pay)"], ["net", "After taxes (take-home pay)"]].map(([value, label]) => (
              <label key={value} className="choice">
                <input type="radio" name={`${p.id}-basis`} checked={d.basis === value} onChange={() => p.onChange({ ...d, basis: value! })} />
                <span>{label}</span>
              </label>
            ))}
          </div>
        )}
      </>
    );
  },
};

const ADDRESS_PARTS = [
  ["line1", "Street address", "wide"], ["unit", "Apartment or suite (optional)", ""], ["city", "City", ""], ["state", "State", ""], ["zip", "Zip code", ""], ["county", "County (if known)", ""],
] as const;
const address: Renderer = {
  empty: {}, entry: "typed",
  isEmpty: (d) => Object.values(d as Record<string, string>).every((x) => !x.trim()),
  fromValue: (v) => Object.fromEntries(Object.entries(v as AddressValue).filter(([, x]) => x !== null)) as Record<string, string>,
  toRaw: (d) => d,
  Input: (p) => {
    const d = p.draft as Record<string, string>;
    return (
      <div className="address" role="group" {...aria(p)}>
        {ADDRESS_PARTS.map(([k, label, cls]) => (
          <label key={k} className={cls || undefined}>
            <span>{label}</span>
            <input type="text" autoComplete="off" inputMode={k === "zip" ? "numeric" : "text"} value={d[k] ?? ""} onChange={(e) => p.onChange({ ...d, [k]: e.target.value })} />
          </label>
        ))}
      </div>
    );
  },
};

/** null: never collected on screen. These are completed by a person on the official form. */
export const renderers: Record<FieldDef["dataType"], Renderer | null> = {
  text: textRenderer(),
  person_name: textRenderer(),
  date: dateInput,
  boolean: single,
  enum: single,
  integer: textRenderer({ inputMode: "numeric", narrow: true }),
  decimal: textRenderer({ inputMode: "decimal", narrow: true }),
  money,
  multi_select: multiple,
  record_refs: multiple,
  phone: textRenderer({ inputMode: "tel", placeholder: "(614) 555-0100", narrow: true, fromValue: (v) => String(v).replace(/^\+1(\d{3})(\d{3})(\d{4})$/, "($1) $2-$3") }),
  email: textRenderer({ inputMode: "email" }),
  address,
  informational: null,
  sensitive_id: null,
  signature: null,
};

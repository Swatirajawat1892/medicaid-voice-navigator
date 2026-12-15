import { allAddresses } from "./answer-lifecycle";
import type { FormRegistry } from "./field-registry";
import { uncoveredOptions } from "./question-planner";
import { createEvaluator, isRequired } from "./rule-evaluator";
import { type Applicability, type FieldAddress, type FormState, getAnswer, type ImplementationStatus } from "./types";

export interface SectionProgress {
  sectionId: string;
  applicability: Applicability;
  implementation: ImplementationStatus;
  /** Applicable, required, engine-collected fields only. */
  required: number;
  confirmed: number;
  pending: FieldAddress[];
  missing: FieldAddress[];
  deferred: FieldAddress[];
  declined: FieldAddress[];
  optionalOpen: number;
  /** Cannot be counted yet: a dependency is open. */
  undetermined: FieldAddress[];
  inactive: number;
  /** Applicable but not collected by this engine release. Never counted as done. */
  unsupported: { address: FieldAddress; implementation: ImplementationStatus }[];
  openLists: string[];
  /** Every applicable required item is confirmed and nothing is left for a person or a later release. */
  complete: boolean;
}

export interface Progress {
  sections: SectionProgress[];
  required: number;
  confirmed: number;
  /** Share of currently known required fields that are confirmed; null when none are known. */
  percentOfKnownRequired: number | null;
  /** Sections that apply (or might) and contain work this engine does not do. */
  unsupportedSections: { sectionId: string; applicability: Applicability; implementation: ImplementationStatus }[];
  complete: boolean;
}

/** Inactive fields are excluded; undetermined and unsupported work is listed, never hidden. */
export function calculateProgress(registry: FormRegistry, state: FormState): Progress {
  const evaluator = createEvaluator(registry, state);
  const addresses = allAddresses(registry, state);

  const sections = registry.sections.all.map((s): SectionProgress => {
    const p: SectionProgress = {
      sectionId: s.id, applicability: evaluator.section(s.id), implementation: s.implementation, required: 0, confirmed: 0,
      pending: [], missing: [], deferred: [], declined: [], optionalOpen: 0, undetermined: [], inactive: 0, unsupported: [], openLists: [], complete: false,
    };
    for (const address of addresses) {
      const f = registry.field(address.fieldId)!;
      if (f.section !== s.id) continue;
      const a = getAnswer(state, address);
      const applies = a.status === "not_applicable" ? "not_applicable" : evaluator.field(address);
      if (applies === "not_applicable") {
        p.inactive++;
      } else if (f.implementation !== "implemented") {
        if (f.implementation !== "informational" && applies === "applicable") p.unsupported.push({ address, implementation: f.implementation });
      } else if (applies === "undetermined") {
        p.undetermined.push(address);
      } else if (!isRequired(registry, evaluator, address)) {
        if (!a.confirmed) p.optionalOpen++;
      } else {
        p.required++;
        if (a.confirmed) p.confirmed++;
        if (a.candidate) p.pending.push(address);
        else if (!a.confirmed) (a.status === "deferred" ? p.deferred : a.status === "declined" ? p.declined : p.missing).push(address);
      }
    }
    for (const g of registry.form.groups) {
      if (g.section !== s.id || g.implementation !== "implemented") continue;
      const applies = evaluator.group(g.id);
      if (applies === "applicable" && (state.collections[g.id] !== "complete" || uncoveredOptions(registry, state, g, evaluator).length > 0)) p.openLists.push(g.id);
    }
    const settled = p.confirmed === p.required && p.pending.length === 0 && p.undetermined.length === 0 && p.openLists.length === 0 && p.unsupported.length === 0;
    const supported = s.implementation === "implemented" || s.implementation === "informational";
    p.complete = p.applicability === "not_applicable" || (p.applicability === "applicable" && settled && supported);
    return p;
  });

  const required = sections.reduce((n, s) => n + s.required, 0);
  const confirmed = sections.reduce((n, s) => n + s.confirmed, 0);
  return {
    sections,
    required,
    confirmed,
    percentOfKnownRequired: required === 0 ? null : Math.floor((confirmed / required) * 100),
    unsupportedSections: sections
      .filter((s) => s.applicability !== "not_applicable" && s.implementation !== "informational" && (s.implementation !== "implemented" || s.unsupported.length > 0))
      .map(({ sectionId, applicability, implementation }) => ({ sectionId, applicability, implementation })),
    complete: sections.every((s) => s.complete),
  };
}

import { allAddresses } from "./answer-lifecycle";
import { fieldState } from "./answer-review";
import type { FormRegistry } from "./field-registry";
import { type OpenIssue, openIssuesFor } from "./open-issues";
import { createEvaluator, isRequired } from "./rule-evaluator";
import { type Applicability, type FieldAddress, type FormState, getAnswer, type ImplementationStatus } from "./types";

export interface SectionProgress {
  sectionId: string;
  applicability: Applicability;
  implementation: ImplementationStatus;
  /** Applicable, required, engine-collected fields only. */
  required: number;
  /** Required fields with a current confirmed value. An answer that needs review is not counted. */
  confirmed: number;
  /** Values waiting for confirmation, required or not. */
  pending: FieldAddress[];
  missing: FieldAddress[];
  /** Kept answers that must be looked at again, required or not. */
  needsReview: FieldAddress[];
  needsClarification: FieldAddress[];
  deferred: FieldAddress[];
  declined: FieldAddress[];
  optionalOpen: number;
  /** Cannot be counted yet: a dependency is open. */
  undetermined: FieldAddress[];
  inactive: number;
  /** Applicable but not collected by this engine release. Never counted as done. */
  unsupported: { address: FieldAddress; implementation: ImplementationStatus }[];
  openLists: string[];
  /** Open questions about the official form that touch an applicable field here. */
  openIssues: OpenIssue[];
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
      pending: [], missing: [], needsReview: [], needsClarification: [], deferred: [], declined: [], optionalOpen: 0, undetermined: [], inactive: 0, unsupported: [], openLists: [], openIssues: [], complete: false,
    };
    for (const address of addresses) {
      const f = registry.field(address.fieldId)!;
      if (f.section !== s.id) continue;
      const what = fieldState(registry, state, address, evaluator);
      if (what === "not_applicable") {
        p.inactive++;
        continue;
      }
      if (what === "undetermined") {
        if (f.implementation === "implemented") p.undetermined.push(address);
        continue;
      }
      if (what === "manual" || what === "external" || what === "unsupported") {
        if (f.implementation !== "informational") p.unsupported.push({ address, implementation: f.implementation });
        continue;
      }
      p.openIssues.push(...openIssuesFor(registry, state, address));
      const required = isRequired(registry, evaluator, address);
      const a = getAnswer(state, address);
      if (required) p.required++;
      if (what === "needs_review") p.needsReview.push(address);
      else if (what === "pending") p.pending.push(address);
      else if (what === "needs_clarification") p.needsClarification.push(address);
      // A correction in progress leaves the earlier confirmed value in force.
      const current = what === "confirmed" || (a.confirmed !== null && !a.recheck && (what === "pending" || what === "needs_clarification"));
      if (!required) {
        if (!current) p.optionalOpen++;
      } else if (current) p.confirmed++;
      else if (what === "deferred") p.deferred.push(address);
      else if (what === "declined") p.declined.push(address);
      else if (what === "unanswered" || what === "needs_clarification") p.missing.push(address);
    }
    for (const g of registry.form.groups) {
      if (g.section === s.id && g.implementation === "implemented" && evaluator.group(g.id) === "applicable" && !evaluator.collectionComplete(g.id)) p.openLists.push(g.id);
    }
    const settled = p.confirmed === p.required && [p.pending, p.needsReview, p.needsClarification, p.undetermined, p.openLists, p.unsupported, p.openIssues].every((x) => x.length === 0);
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

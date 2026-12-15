import { createFormState, type FormRegistry, type FormState } from "../../core/form-engine";
import { ohioMedicaidRegistry } from "../../../forms/ohio-medicaid/2025-11";
import { syntheticHousehold } from "../../../forms/ohio-medicaid/2025-11/synthetic-application";

/**
 * Every form version this release can open, by form ID and schema version.
 * When a new version is introduced, ADD it and keep the old definition here:
 * an application stays on the version it was started with, and answers are
 * never carried over to another version by guessing (reviewer decision,
 * TASK-003C).
 */
const REGISTRIES: readonly FormRegistry[] = [ohioMedicaidRegistry];

export const findRegistry = (formId: string, schemaVersion: string): FormRegistry | undefined => REGISTRIES.find((r) => r.form.formId === formId && r.form.schemaVersion === schemaVersion);

/** SYNTHETIC: an empty application, or the invented example family. */
export function startingState(start: "empty" | "example"): { registry: FormRegistry; state: FormState } {
  return { registry: ohioMedicaidRegistry, state: start === "example" ? syntheticHousehold().scenario.state : createFormState(ohioMedicaidRegistry) };
}

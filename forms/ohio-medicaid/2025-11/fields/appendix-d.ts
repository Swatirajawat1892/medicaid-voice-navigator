import type { FieldDef } from "../../../../src/core/form-engine/types";

/**
 * Appendix D (pages 23-24) asks the same questions as Step 2: Person 2. Its
 * wording is the "appendix_d" variant on each person.* field in household.ts,
 * so a third, fourth or tenth person is simply another household_member
 * record. Defining the questions again here would create two sources of truth.
 */
export const appendixDFields: FieldDef[] = [];

import { createFormRegistry, type FormRegistry } from "../../../src/core/form-engine/field-registry";
import type { FormDefinition } from "../../../src/core/form-engine/types";
import { FORM_ID, SCHEMA_VERSION } from "./define";
import { appendixAFields } from "./fields/appendix-a";
import { appendixBFields } from "./fields/appendix-b";
import { appendixCFields } from "./fields/appendix-c";
import { appendixDFields } from "./fields/appendix-d";
import { appendixEFields } from "./fields/appendix-e";
import { applicantFields } from "./fields/applicant";
import { healthCoverageFields } from "./fields/health-coverage";
import { householdFields } from "./fields/household";
import { incomeFields } from "./fields/income";
import { groups } from "./groups";
import manifest from "./manifest.json";
import { contactIsAnswering, HOUSEHOLD, person1IsAnswering } from "./rules";
import { sections } from "./sections";

/** ODM 07216 (Rev. 11/2025) as a logical form. Logical IDs are independent of PDF widget names. */
export const ohioMedicaidForm: FormDefinition = {
  formId: FORM_ID,
  title: manifest.title,
  revision: manifest.revision,
  schemaVersion: SCHEMA_VERSION,
  pageCount: manifest.source.pageCount,
  parties: {
    people: { group: HOUSEHOLD, primaryTag: "person_1", primaryLabel: "Person 1", relationshipField: "person.relationship_to_person_1", selfWhen: person1IsAnswering },
    contact: { nameField: "applicant.first_name", fallback: "the contact person", selfWhen: contactIsAnswering },
  },
  sections,
  groups,
  fields: [...applicantFields, ...householdFields, ...incomeFields, ...healthCoverageFields, ...appendixAFields, ...appendixBFields, ...appendixCFields, ...appendixDFields, ...appendixEFields],
};

/** Validated on first import: an invalid definition fails at startup, not mid-application. */
export const ohioMedicaidRegistry: FormRegistry = createFormRegistry(ohioMedicaidForm);

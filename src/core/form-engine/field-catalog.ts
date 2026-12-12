/**
 * SAMPLE ONLY (TASK-001). A tiny, static catalog of logical field definitions
 * used to prove the typed-tool path end to end. The real versioned schema for
 * ODM 07216 lands in forms/ohio-medicaid/ in TASK-003. Field IDs are logical,
 * not PDF widget names. Page/step references follow docs/PROJECT_SPEC.md.
 */
export type FieldValueType = "text" | "enum" | "money" | "boolean" | "date";

export interface FieldDefinition {
  fieldId: string;
  label: string;
  formStep: string;
  formPage: number;
  scope: "application" | "person";
  valueType: FieldValueType;
  options?: readonly string[];
  /** Collection guidance the assistant must respect. */
  guidance: string;
}

const FIELDS: readonly FieldDefinition[] = [
  {
    fieldId: "applicant.first_name",
    label: "First name",
    formStep: "Step 1",
    formPage: 5,
    scope: "application",
    valueType: "text",
    guidance: "Confirm spelling explicitly before treating as confirmed.",
  },
  {
    fieldId: "person.date_of_birth",
    label: "Date of birth",
    formStep: "Step 2",
    formPage: 6,
    scope: "person",
    valueType: "date",
    guidance: "Ask directly. Never infer from age or other answers.",
  },
  {
    fieldId: "income.gross_pay_amount",
    label: "Gross pay per pay period",
    formStep: "Step 3",
    formPage: 10,
    scope: "person",
    valueType: "money",
    guidance: "Gross, before deductions. Distinguish zero from unknown.",
  },
  {
    fieldId: "income.pay_frequency",
    label: "How often paid",
    formStep: "Step 3",
    formPage: 10,
    scope: "person",
    valueType: "enum",
    options: ["weekly", "biweekly", "twice_monthly", "monthly", "yearly", "other"],
    guidance: "Never assume a frequency; ask if the user did not state one.",
  },
];

const BY_ID = new Map(FIELDS.map((f) => [f.fieldId, f]));

export function getFieldDefinition(fieldId: string): FieldDefinition | undefined {
  return BY_ID.get(fieldId);
}

export function listFieldIds(): string[] {
  return FIELDS.map((f) => f.fieldId);
}

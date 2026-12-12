/**
 * SAMPLE CATALOG (TASK-001, extended in TASK-002). A tiny, static catalog of logical field definitions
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
  /** TASK-002: only fields marked writable may be proposed/confirmed. */
  writable?: boolean;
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
    writable: true,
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

export function isWritableField(fieldId: string): boolean {
  return getFieldDefinition(fieldId)?.writable === true;
}

export function listWritableFields(): FieldDefinition[] {
  return FIELDS.filter((f) => f.writable === true);
}

/**
 * Normalizes and validates a candidate value for a writable field. Returns
 * null when the value is not acceptable. Names: letters (any script), spaces,
 * apostrophes, hyphens and periods; 1-50 characters; no digits.
 */
export function normalizeFieldValue(fieldId: string, raw: string): string | null {
  if (fieldId !== "applicant.first_name") return null;
  const value = raw.normalize("NFC").trim().replace(/\s+/g, " ");
  if (!/^\p{L}[\p{L}\p{M}' .-]{0,49}$/u.test(value)) return null;
  return value;
}

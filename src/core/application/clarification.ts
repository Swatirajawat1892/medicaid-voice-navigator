/**
 * The only reasons a question may be marked as needing a clearer answer. They
 * are stored with the answer and in the audit trail, so free text is never
 * accepted. No imports: the browser uses this too. A test keeps the list equal
 * to what the form engine can report.
 */
export const CLARIFICATION_REASONS = ["INVALID_FORMAT", "AMBIGUOUS_DATE", "AMBIGUOUS_FREQUENCY", "GROSS_REQUIRED", "BASIS_UNSPECIFIED"] as const;
export type ClarificationReason = (typeof CLARIFICATION_REASONS)[number];
export const isClarificationReason = (code: string): code is ClarificationReason => (CLARIFICATION_REASONS as readonly string[]).includes(code);

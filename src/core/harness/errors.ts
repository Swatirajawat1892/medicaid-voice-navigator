/**
 * Stable error codes returned to the model and browser. Messages are fixed
 * text per code: no raw validation output, argument values or upstream error
 * bodies are ever included.
 */
export const ERROR_MESSAGES = {
  SCOPE_DENIED: "This session is not authorized for that application.",
  UNKNOWN_TOOL: "That tool is not available.",
  TOOL_CALL_ID_REQUIRED: "Tool call identity missing; the call was not executed.",
  AGENT_CONTEXT_REQUIRED: "State changes are only accepted from an agent conversation turn.",
  INVALID_ARGUMENTS: "Arguments did not match the tool schema. See fields for the invalid paths.",
  UNKNOWN_FIELD: "One or more field IDs are not part of this form.",
  FIELD_NOT_WRITABLE: "That field cannot be collected in this demo.",
  INVALID_VALUE: "The value is not acceptable for this field. Ask the user to repeat or spell it.",
  AMBIGUOUS_REQUEST: "The same field appears more than once in one request.",
  ALREADY_CONFIRMED: "This field is already confirmed. Corrections are not supported in this demo.",
  IDEMPOTENCY_CONFLICT: "This tool call ID was already used with different arguments.",
  STALE_TURN: "The user started speaking again before this call finished. It was not applied; respond to the user's latest words.",
  STALE_VERSION: "Application state changed. Use currentVersion if the action is still appropriate.",
  RESPONSE_CANCELLED: "The response containing this call was cancelled; the call was not applied.",
  PROPOSAL_NOT_CURRENT: "That proposal is not the current pending proposal for the field.",
  CONFIRMATION_NOT_PRESENTED: "The proposed value has not been read back to the user yet. Read it back and ask for confirmation.",
  CONFIRMATION_PROMPT_INTERRUPTED: "The confirmation question was interrupted. Ask again and wait for an explicit answer.",
  CONFIRMATION_REQUIRES_USER_REPLY: "Confirmation requires the user's explicit reply after the read-back.",
  CONFIRMATION_NOT_AFFIRMATIVE: "The user's reply was not a confirmation. Do not confirm; ask what the correct value is.",
  CONFIRMATION_EVIDENCE_UNCERTAIN: "The user's reply could not be verified as a clear yes. Ask them to answer yes or no, or to press Confirm on screen.",
  PROPOSAL_NOT_SUPPORTED: "Nothing recorded: that is not the applicant's first name as the user last stated it. Never guess. Say briefly: \"I'm sorry, I didn't catch your name clearly. Could you repeat it?\"",
  PROPOSAL_EVIDENCE_UNCERTAIN: "Nothing recorded: the user's words could not be verified. Say briefly: \"I'm sorry, I didn't catch your name clearly. Could you say it again and spell it?\"",
  PROPOSAL_SPELLING_UNCERTAIN: "Nothing recorded: part of the name was unclear (the reason says which part). Ask only for that part, for example: \"I caught most of that. Could you repeat the last two letters?\"",
  INTERNAL_ERROR: "The operation failed and was not applied.",
} as const;

export type ErrorCode = keyof typeof ERROR_MESSAGES;

export class ToolRejection extends Error {
  constructor(
    public readonly code: ErrorCode,
    public readonly details: { currentVersion?: number; fields?: string[]; reason?: string } = {},
  ) {
    super(code);
    this.name = "ToolRejection";
  }
}

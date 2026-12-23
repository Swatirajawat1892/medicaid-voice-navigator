import { WHOLE_REASONS } from "../core/voice/selection";
import { ADDRESS_PARTS } from "../core/voice/address";
import { APPLICATION_TOOLS } from "../core/voice/tools";
import { TOOL_SPECS } from "../core/harness/tool-specs";

/**
 * Every fixed word that telemetry may contain. A code that is not listed is
 * stored as "unlisted", so a value that ends up in a code field by mistake (a
 * name, a transcript) is never stored. A new reason code has to be added here
 * to become visible: that is intended.
 */
const words = (s: string) => s.trim().split(/\s+/);

const CODES = new Set<string>([
  // Step kinds, reply kinds and triggers
  ...words("answer confirm review add more done greeting turn clarify resume continuation forced_propose ui_follow_up speech follow_up gate_resp gate_del gate_txt gate_dtx"),
  // Outcomes and states
  ...words("ok failed error success aborted accepted rejected pending timeout completed cancelled incomplete delivered interrupted executed replayed refused saved undelivered not_said asked_for added applied not_applied was_applied was_not_applied unknown applicable not_applicable undetermined deferred declined complete collecting open confirmed asked superseded not_committed abandoned committed rolled_back duplicate"),
  // Input gate, transcript quality and evidence (core/transcript, core/harness)
  ...words("accepted_low_confidence empty noise_only likely_phantom prompt_echo very_low_confidence unexpected_script unexpected_script_fragment low_confidence low_confidence_short transcription_failed transcript_timeout transcript_unavailable transcript_uncertain transcript_unreliable clarify_limit text_replace_failed audio_item_unavailable send_failed delete_failed create_failed delete_timeout create_timeout text_mode"),
  ...words("affirmative negative uncertain supported unsupported negation question hedge too_long no_clear_yes extra_content no_evidence no_user_text no_user_reply no_user_turn ui_click typed typed_value_is_not_confirmation typed_value_mismatch click_is_not_a_value third_party no_name_in_current_answer no_name_statement letters_uncertain spoken_name_uncertain spelling_incomplete spelling_overrides_spoken spelling_authoritative not_the_current_answer heard_differently spoken affirmative_statement answer_itself not_needed never_read_back not_delivered revision"),
  // Confirmation verdicts
  ...words("CONFIRMATION_DENIED CONFIRMATION_UNCERTAIN CONFIRMATION_NOT_READ_BACK CONFIRMATION_APPLICATION_CHANGED AFFIRMED DENIED UNCERTAIN NOT_READ_BACK APPLICATION_CHANGED GROUNDED READS_BACK_PROPOSAL"),
  // Grounding, harness and form engine
  ...words("ACCESS_ENDED AGENT_CONTEXT_REQUIRED ALREADY_CONFIRMED ALREADY_LISTED AMBIGUOUS_DATE AMBIGUOUS_FREQUENCY AMBIGUOUS_REQUEST ANSWER_YES_OR_NO APPLICABILITY_UNDETERMINED APPLICATION_UNREACHABLE ARCHIVED BASIS_MISSING BASIS_UNSPECIFIED CALL_ID_REUSED CANDIDATE_MISMATCH CHOICE_UNCLEAR COMMAND_ID_REUSED CONFIRMATION_EVIDENCE_UNCERTAIN CONFIRMATION_NOT_AFFIRMATIVE CONFIRMATION_NOT_PRESENTED CONFIRMATION_PROMPT_INTERRUPTED CONFIRMATION_REQUIRES_USER_REPLY"),
  ...words("DATE_IMPOSSIBLE DATE_INCOMPLETE DATE_IN_FUTURE DATE_IN_PAST DUPLICATE_TAG EXCLUSIVE_OPTION EXTERNAL_PARTY_REQUIRED FIELD_NOT_APPLICABLE FIELD_NOT_WRITABLE FREQUENCY_AMBIGUOUS GROSS_REQUIRED HAS_CONFIRMED_VALUE IDEMPOTENCY_CONFLICT INTERNAL INTERNAL_ERROR INVALID_ARGUMENTS INVALID_DATE INVALID_FORMAT INVALID_OPTION INVALID_REFERENCE INVALID_REQUEST INVALID_STATE INVALID_TAG INVALID_VALUE LIST_NOT_AVAILABLE MANUAL_ONLY MISSING_REQUIRED_TAG NEEDS_SCREEN NET_PAY NO_DAY NO_ITEM_ID NO_PENDING_VALUE NO_QUESTION NO_REPLY NO_YEAR"),
  ...words("NOT_A_CONFIRMED_ANSWER NOT_APPLICABLE NOT_ASKED_YET NOT_COLLECTABLE NOT_FOUND NOTHING_TO_REVIEW NOT_PERMITTED NOT_SAVED NOT_THE_PENDING_VALUE NOT_UNDER_REVIEW NOT_WHAT_WAS_SAID OUT_OF_RANGE PARENT_NOT_ALLOWED PARENT_REQUIRED PART_MISSING PERSON_1_FIRST PERSON_UNCLEAR PROPOSAL_EVIDENCE_UNCERTAIN PROPOSAL_NOT_CURRENT PROPOSAL_NOT_SUPPORTED PROPOSAL_SPELLING_UNCERTAIN REFERENCE_OUT_OF_SCOPE REQUEST_ID_REUSED RESPONSE_CANCELLED SCOPE_DENIED SESSION_ENDED SEVERAL_READINGS SHORT_YEAR SPELLING_UNCERTAIN"),
  ...words("STALE_REVISION STALE_TURN STALE_VERSION TAG_IN_USE TARGET_UNCLEAR TOO_FEW_RECORDS TOO_LARGE TOOL_CALL_ID_REQUIRED TOO_LONG TRANSCRIPT_UNCERTAIN UNCLEAR UNCOVERED_OPTIONS UNKNOWN_FIELD UNKNOWN_GROUP UNKNOWN_OPTION UNKNOWN_RECORD UNKNOWN_TOOL UNKNOWN_VALUE UNSUPPORTED_SCHEMA_VERSION USER_POSTPONED USER_SPEAKING PHONE_INCOMPLETE EMAIL_INCOMPLETE WRONG_ADDRESS WRONG_KIND WRONG_PARENT WRONG_PERSON WRONG_SCOPE SEND_FAILED SUPERSEDED"),
  // Server, provider and session
  ...words("DATABASE_BUSY DATABASE_NOT_READY DATABASE_UNAVAILABLE UPSTREAM_CALL_FAILED UPSTREAM_NO_CALL_ID client_end replaced expired never_connected access_ended server_shutdown application_changed repeat_requested user_speech application turn_detected client_cancelled max_output_tokens content_filter invalid_request_error server_error response_cancel_not_active conversation_already_has_active_response item_truncate_invalid_item_id rate_limit_exceeded session_expired"),
  // Commands and repository operations
  ...words("propose reject reaffirm set_aside mark_not_applicable add_record remove_record set_collection load execute reconcile voice emr text"),
  // Answer types
  ...words("boolean enum multi_select record_refs date integer money phone email address text person_name"),
  // Cost (src/cost)
  ...words("missing_usage unknown_model no_price_for_kind inconsistent_usage zero_usage unknown_cache_split less_than_instructions total_mismatch"),
  // Bounded context (src/core/voice/selection.ts)
  ...WHOLE_REASONS, ...words("selected whole"),
  // Model and effort reported by the provider
  ...words("as_requested different not_reported"),
  // TASK-003D.2: notices, revisions, parts, groups, interruptions
  ...words("none quiet obsolete started reopened left_for_screen confirmed_on_screen not_confirmed not_understood planned asked_again confirmation_asked confirmation_asked_again partial reused speech_detected push_to_talk barge_in sustained_speech closing_words sound_held possible_speech pressed released on off active inactive requested corrected unclear missing not_asked unclear_speech spelling spelled_letters"),
  // TASK-REL-001: changes the user asked for
  "called_off",
]);
/** Names of the parts of structured answers; "which": asked which part is wrong. Never their content. */
const PARTS = new Set<string>([...ADDRESS_PARTS.map((p) => p.key), "which"]);
const PART_STATES = new Set(["ok", "missing", "not_said", "none"]);
/** How the arguments of a tool call did not fit: names from our own tool definitions, never what the model wrote. */
const ARGUMENTS = new Set<string>([...Object.values(APPLICATION_TOOLS).flatMap((t) => Object.keys(t.input.shape)), "all", "other"]);
const FAULTS = new Set(["missing", "wrong_format", "not_allowed", "unreadable"]);

/** Event names used for logs and for spans without a duration. */
const EVENTS = new Set<string>([
  ...words("session.different input.accepted input.rejected input.clarification input.ignored grounding.accepted grounding.rejected tool.executed tool.refused tool.failed tool.duplicate candidate.proposed readback.delivered readback.interrupted readback.omitted confirmation.accepted confirmation.rejected revision.stale command.applied command.refused command.duplicate command.failed command.outcome_unclear command.reconciled application.changed application.branch question.omitted question.undelivered question.interrupted question.requested question.recovery response.withheld response.dropped response.cancelled response.failed assistant.interrupted assistant.stopped transcript.timeout provider.error session.started session.ended session.failed session.connection runtime.error telemetry.suppressed telemetry.error change.requested tool.arguments group.confirmed group.partial group.refused structured.started structured.collecting structured.complete structured.reopened structured.deferred structured.left_for_screen revision.changed application.notice question.planned question.left_for_screen question.confirmed_on_screen question.reused response.held speech_filter.state speech_filter.possible speech_filter.held speech_filter.passed talk_button.pressed talk_button.released talk_button.mode harness.other mastra.framework"),
]);

export interface FormNames {
  /** Field ID -> section ID. */
  fields: ReadonlyMap<string, string>;
  sections: ReadonlySet<string>;
  groups: ReadonlySet<string>;
}
let form: FormNames = { fields: new Map(), sections: new Set(), groups: new Set() };
/** The questions, sections and lists of the form. Their IDs are part of the program, not of an application. */
export const setFormNames = (names: FormNames) => { form = names; };
export const sectionOf = (fieldId: unknown) => (typeof fieldId === "string" ? form.fields.get(fieldId) : undefined);

/** For other modules that have codes or events of their own, such as new confirmation reasons. Fixed words only. */
export function registerVocabulary(more: { codes?: readonly string[]; events?: readonly string[] }): void {
  const fixed = /^[A-Za-z][A-Za-z0-9_.]{0,63}$/;
  for (const c of more.codes ?? []) if (fixed.test(c)) CODES.add(c);
  for (const e of more.events ?? []) if (fixed.test(e)) EVENTS.add(e);
}

const TOOLS = new Set<string>([...Object.keys(APPLICATION_TOOLS), ...Object.keys(TOOL_SPECS), "sample_get_field_definition"]);
export const UNLISTED = "unlisted";
export const knownTool = (v: string) => (TOOLS.has(v) ? v : UNLISTED);
export const knownEvent = (v: string) => (EVENTS.has(v) ? v : "harness.other");
export const knownField = (v: string) => form.fields.has(v);
export const knownSection = (v: string) => form.sections.has(v);
/** "zip" or "line1 city": every name must be a known part. */
export const knownParts = (v: string) => v.split(" ").every((p) => PARTS.has(p));
/** "line1:ok unit:not_said ..." */
export const knownCompletion = (v: string) => v.split(" ").every((x) => { const [p, state, ...more] = x.split(":"); return more.length === 0 && ((PARTS.has(p!) && PART_STATES.has(state ?? "")) || (ARGUMENTS.has(p!) && FAULTS.has(state ?? ""))); });
export const knownGroup = (v: string) => form.groups.has(v);
/** "clarify_limit:low_confidence" and "low_confidence,empty" keep their listed parts; everything else is "unlisted". */
export function knownCode(v: string): string {
  const parts = v.split(/[:,]/).map((p) => p.trim()).filter(Boolean);
  const known = parts.filter((p) => CODES.has(p));
  return known.length ? known.join(":") : UNLISTED;
}

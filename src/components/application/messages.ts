import type { CommandOutcome, StoreCode } from "@/core/application/store";
import type { FieldState } from "@/core/form-engine";

type Code = Extract<CommandOutcome, { ok: false }>["code"];

/** What went wrong and what to do, in plain words. Typed so that a new engine code cannot be forgotten. */
export const messages: Record<Code, string> = {
  UNKNOWN_VALUE: "It looks like you don't know this yet. Choose “Skip for now” and come back to it later.",
  EMPTY: "Please enter or choose an answer first.",
  INVALID_FORMAT: "We couldn't read that. Please check it and fill in every required part.",
  INVALID_DATE: "That isn't a date we can read. Use month/day/year, like 03/14/1988.",
  AMBIGUOUS_DATE: "Please enter the full date with a four-digit year, like 03/14/1988.",
  INVALID_OPTION: "Please choose one of the listed answers.",
  AMBIGUOUS_FREQUENCY: "“Bimonthly” can mean twice a month or every two months. Please choose one of the listed answers.",
  GROSS_REQUIRED: "The form asks for pay before taxes. Look for “gross pay” on a pay stub, or skip this for now.",
  BASIS_UNSPECIFIED: "Please say whether this amount is before or after taxes.",
  NOT_COLLECTABLE: "This can't be entered here. It is filled in by hand on the official form.",
  TOO_LONG: "That is too long for this question. Please shorten it.",
  OUT_OF_RANGE: "That number is outside what this question accepts. Please check it.",
  DATE_IN_FUTURE: "That date is in the future. Please check it.",
  DATE_IN_PAST: "That date is in the past. Please check it.",
  AS_OF_REQUIRED: "Today's date isn't available, so this date can't be checked. Please reload the page.",
  EXCLUSIVE_OPTION: "“None” can't be combined with other answers.",
  UNKNOWN_OPTION: "That answer is no longer one of the choices. Please choose again.",
  UNKNOWN_RECORD: "This refers to someone or something that was removed. Please choose again.",
  REFERENCE_OUT_OF_SCOPE: "This question is only about people who want health coverage. Please choose again.",
  UNKNOWN_FIELD: "This question doesn't exist on this form.",
  WRONG_SCOPE: "That answer doesn't belong to this person or item.",
  FIELD_NOT_APPLICABLE: "Because of another answer, this question no longer applies.",
  APPLICABILITY_UNDETERMINED: "Another question has to be answered first.",
  MANUAL_ONLY: "This is filled in by hand on the official form. Please don't enter it here.",
  EXTERNAL_PARTY_REQUIRED: "Only the employer can answer this.",
  NO_PENDING_VALUE: "There is nothing waiting to be confirmed here.",
  CANDIDATE_MISMATCH: "This answer changed while you were looking at it. Please check it again.",
  HAS_CONFIRMED_VALUE: "This question already has a confirmed answer. Change it instead.",
  NO_STATED_PRECONDITION: "This question can't be marked as not applying.",
  NOTHING_TO_REVIEW: "This answer is already up to date.",
  UNKNOWN_GROUP: "This list doesn't exist on this form.",
  PARENT_REQUIRED: "Please choose a person first.",
  PARENT_NOT_ALLOWED: "This can't be added to a person.",
  WRONG_PARENT: "This can't be added to that person.",
  INVALID_TAG: "This can't be added here.",
  TAG_IN_USE: "There is already a Person 1. Remove that person first.",
  NOT_APPLICABLE: "Because of another answer, this list doesn't apply.",
  TOO_FEW_RECORDS: "This list needs at least one entry before it can be finished.",
  MISSING_REQUIRED_TAG: "The household needs a Person 1 before this list can be finished.",
  DUPLICATE_TAG: "Only one person can be Person 1.",
  UNCOVERED_OPTIONS: "Something you chose earlier isn't listed yet, or its type isn't confirmed.",
  STALE_REVISION: "The application changed in the meantime. Please check the answer and try again.",
  UNAVAILABLE: "Your change couldn't be saved. Please try again.",
  COMMAND_ID_REUSED: "Your change couldn't be saved. Please try again.",
  RECOVERED: "Your earlier change was saved after all. Please check the answers and try again if needed.",
  WRONG_ADDRESS: "This page was opened at an address the application doesn't accept changes from. Please open it at its usual address.",
  ARCHIVED: "This application was archived, so it can't be changed.",
  NOT_FOUND: "This application can't be opened from this browser.",
  NO_SESSION: "Your session has ended, so this application can't be changed from this browser.",
  UNSUPPORTED_SCHEMA_VERSION: "This application was started with a different version of the form and can't be opened here.",
};

/** Why an application, or the list of applications, can't be shown. */
export const loadFailure: Record<StoreCode, string> = {
  UNAVAILABLE: "Saved applications can't be reached right now. Nothing new can be saved until this works again. Answers already saved are not affected.",
  NOT_FOUND: "This application can't be opened from this browser. It may belong to another browser, or the link may be wrong.",
  NO_SESSION: "This browser has no access to this application, or its access has ended.",
  WRONG_ADDRESS: "This page was opened at an address the application doesn't accept changes from. Please open it at its usual address.",
  RECOVERED: "This application changed. Please try again.",
  ARCHIVED: "This application was archived.",
  UNSUPPORTED_SCHEMA_VERSION: "This application was started with a different version of the form. It is still saved, but it can't be opened here.",
  STALE_REVISION: "This application changed. Please try again.",
  COMMAND_ID_REUSED: "Something went wrong. Please try again.",
};

/** Status pills: always text, never color alone. */
export const states: Record<FieldState, { label: string; tone: "ok" | "warn" | "bad" | "info" | "" }> = {
  confirmed: { label: "Confirmed", tone: "ok" },
  pending: { label: "Not confirmed yet", tone: "warn" },
  needs_review: { label: "Please check again", tone: "warn" },
  needs_clarification: { label: "Needs a clearer answer", tone: "warn" },
  unanswered: { label: "Not answered", tone: "" },
  deferred: { label: "Skipped for now", tone: "info" },
  declined: { label: "Left blank", tone: "" },
  undetermined: { label: "Depends on another answer", tone: "" },
  not_applicable: { label: "Doesn't apply", tone: "" },
  manual: { label: "Fill in by hand", tone: "info" },
  external: { label: "Employer fills this in", tone: "info" },
  unsupported: { label: "Not available here yet", tone: "info" },
};

export const reviewReason: Record<"INVALID_REFERENCE" | "BRANCH_REACTIVATED" | "PRIMARY_PERSON_CHANGED", string> = {
  INVALID_REFERENCE: "Someone in this answer was removed, or no longer fits the question. Please choose again.",
  BRANCH_REACTIVATED: "You answered this earlier, then it stopped applying. It applies again, so please check it.",
  PRIMARY_PERSON_CHANGED: "Person 1 was changed after you answered this, so please check it.",
};

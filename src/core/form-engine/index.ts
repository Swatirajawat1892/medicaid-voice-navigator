/** Reusable form engine: pure TypeScript, no LLM, voice, Mastra or database. */
export * from "./types";
export * from "./rule-types";
export { createFormRegistry, type FormRegistry } from "./field-registry";
export { affectedBy, ruleReferences } from "./dependency-graph";
export { activeRecords, createEvaluator, isRequired, type Evaluator, type TraceNode, type Truth } from "./rule-evaluator";
export { projectExplanation, projectTrace, type TraceMetadata } from "./trace-projection";
export { collectionIssues, type CollectionIssue } from "./collections";
export { FIELD_STATES, fieldState, referenceChoices, reviewFlags, type FieldState, type ReviewFlag } from "./answer-review";
export { normalizeValue, type NormalizeCode, type Normalized } from "./value-normalizer";
export { validateValue, type ValidationCode } from "./field-validator";
export { addRecord, createFormState, removeRecord, setCollection, type RecordCode } from "./repeatable-groups";
export { removalImpact, type RemovalImpact } from "./removal-impact";
export {
  allAddresses, applicabilityChanges, confirmAnswer, markNotApplicable, proposeAnswer, reaffirmAnswer, rejectCandidate, requestClarification, setAside,
  type AnswerCode, type AnswerResult, type ApplicabilityChange,
} from "./answer-lifecycle";
export { nextQuestion, planQuestions, type PlanItem } from "./question-planner";
export { questionText, recordLabel, recordNumber } from "./wording";
export { calculateProgress, type Progress, type SectionProgress } from "./progress-calculator";
export { displayValue, projectReview, type ReviewEntry, type ReviewProjection } from "./review-projector";
export { openIssuesFor, sourceFor, type OpenIssue } from "./open-issues";
export { restoreFormState, type RestoreResult } from "./state-restore";

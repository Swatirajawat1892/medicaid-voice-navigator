/** Reusable form engine: pure TypeScript, no LLM, voice, Mastra or database. */
export * from "./types";
export * from "./rule-types";
export { createFormRegistry, type FormRegistry } from "./field-registry";
export { affectedBy, ruleReferences } from "./dependency-graph";
export { activeRecords, createEvaluator, isRequired, type Evaluator, type TraceNode, type Truth } from "./rule-evaluator";
export { normalizeValue, type NormalizeCode, type Normalized } from "./value-normalizer";
export { validateValue, type ValidationCode } from "./field-validator";
export { addRecord, createFormState, removeRecord, setCollection } from "./repeatable-groups";
export {
  allAddresses, applicabilityChanges, confirmAnswer, markNotApplicable, proposeAnswer, rejectCandidate, requestClarification, setAside,
  type AnswerCode, type AnswerResult, type ApplicabilityChange,
} from "./answer-lifecycle";
export { nextQuestion, planQuestions, questionText, recordLabel, type PlanItem } from "./question-planner";
export { calculateProgress, type Progress, type SectionProgress } from "./progress-calculator";
export { displayValue, projectReview, sourceFor, type ReviewProjection } from "./review-projector";

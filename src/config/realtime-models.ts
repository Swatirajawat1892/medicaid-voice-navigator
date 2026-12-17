/**
 * What is known about Realtime models (TASK-COST-003). Read on 2026-12-17:
 * - Efforts and where they are set: openai@7.74.0 `RealtimeReasoningEffort`, `RealtimeSessionCreateRequest.reasoning`.
 * - "configurable reasoning effort": https://developers.openai.com/api/docs/models/gpt-realtime-2.1 and .../gpt-realtime-2.1-mini
 * The documentation names no efforts for a single model. Whether one is really used is checked in each call, against what
 * the provider reports (VoiceSessionController.providerSession).
 */
export const REASONING_EFFORTS = ["minimal", "low", "medium", "high", "xhigh"] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];
/** Used by the provider when nothing is sent (API reference of session.update). */
export const PROVIDER_DEFAULT_EFFORT: ReasoningEffort = "low";

const REASONING_MODELS: ReadonlySet<string> = new Set(["gpt-realtime-2", "gpt-realtime-2.1", "gpt-realtime-2.1-mini"]);
const base = (model: string) => model.replace(/-\d{4}-\d{2}-\d{2}$/, "");
/** Exactly a listed model or a dated snapshot of one. Others are not assumed to take an effort. */
export const supportsReasoning = (model: string): boolean => REASONING_MODELS.has(base(model));
/** "gpt-realtime-2.1" may be answered with its snapshot. The small model is not a snapshot of the large one. */
export const sameModel = (requested: string, reported: string): boolean => reported === requested || (base(reported) === requested && base(requested) === requested);

/** What the provider says it uses, next to what was asked for. "not_reported": it did not say, which is not a yes. */
export type Agreement = "as_requested" | "different" | "not_reported";
export interface ProviderSession { model: string | null; reasoningEffort: string | null; modelAgreement: Agreement; effortAgreement: Agreement }
export function compareSession(requested: { model: string; reasoningEffort?: ReasoningEffort | undefined }, session: unknown): ProviderSession {
  const s = (session ?? {}) as { model?: unknown; reasoning?: { effort?: unknown } | null };
  const model = typeof s.model === "string" ? s.model : null, reasoningEffort = typeof s.reasoning?.effort === "string" ? s.reasoning.effort : null;
  return {
    model, reasoningEffort, modelAgreement: model === null ? "not_reported" : sameModel(requested.model, model) ? "as_requested" : "different",
    effortAgreement: reasoningEffort === null ? "not_reported" : reasoningEffort === (requested.reasoningEffort ?? PROVIDER_DEFAULT_EFFORT) ? "as_requested" : "different",
  };
}

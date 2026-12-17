import { normalizeWords } from "../harness/confirmation-evidence";

/**
 * What a reply gets to see of the conversation (TASK-COST-002, experimental).
 *
 * "full": everything said so far, as the provider keeps it.
 * "bounded": the server's own state in the instructions, plus references to
 * the few items this reply needs, always with everything said about the current
 * question. What is recorded is still checked against all accepted turns on
 * the server, so a smaller context can make the model ask again, but cannot
 * make the server accept something that was not said.
 *
 * Where the server cannot tell what is needed, the reply gets the whole
 * conversation, and the reason is recorded.
 */
export const CONTEXT_MODES = ["full", "bounded"] as const;
export type ContextMode = (typeof CONTEXT_MODES)[number];

/** Why a reply in bounded mode still gets the whole conversation. */
export const WHOLE_REASONS = [
  "too_many_turns", "earlier_reference", "asks_about_conversation", // decided by the conversation
  "turn_unavailable", "tool_item_unavailable", "provider_rejected", "switched_off", // found out by the controller
] as const;
export type WholeReason = (typeof WHOLE_REASONS)[number];

export interface SelectedItems {
  /** User turns, oldest first. */
  turns: number[];
  /** What the assistant said last. Helpful, never necessary: the question is in the instructions. */
  lastReply: boolean;
  /** Tool calls since the user's last turn, each with its result. */
  toolResults: boolean;
}
export type Selection = SelectedItems | { whole: WholeReason };

/** More turns about one question than this are unusual. Then nothing is left out. */
export const MAX_TURNS = 12;

const CONVERSATION = [
  /\bwhat (?:did|have|had) i (?:just )?(?:say|said|tell|told|answer|answered|give|given)\b/,
  /\b(?:what|which|when|why|how) (?:did|was|were|have|had) (?:you|we|it|that|the)\b.*\b(?:earlier|before|at the beginning|at the start|a while ago|previously)\b/,
  /\b(?:you|we) (?:said|asked|told|talked|mentioned)\b.*\b(?:earlier|before|at the beginning|at the start|a while ago|previously)\b/,
];
const ANSWER = [
  /\b(?:the )?same (?:as|one|thing|answer|address|number|name|date|amount|place)\b/,
  /\balready (?:told|tell|gave|give|said|say|answered|answer|mentioned|did)\b/,
  /\b(?:like|as) i (?:just )?(?:said|told|mentioned)\b/,
  /\b(?:the one|what|that) i (?:told|gave|said|mentioned)\b/,
  /\bi (?:told|gave) you\b/,
  /^(?:the )?same$|\bas before\b|\bsame again\b/,
];
/** Whether the user points at something said earlier: at the talk itself, or at an answer they gave. */
export function refersBack(said: string): "conversation" | "answer" | null {
  const w = normalizeWords(said).join(" ");
  if (CONVERSATION.some((r) => r.test(w))) return "conversation";
  return ANSWER.some((r) => r.test(w)) ? "answer" : null;
}

/** First of the state lines. Tells the model that it sees a part, and what to do when that is not enough. */
export const PARTIAL_VIEW = "You see only the parts of the conversation that matter for this reply. This context is complete and current. If the user refers to something that is not in it, say that you need them to say it once more. Never guess it.";

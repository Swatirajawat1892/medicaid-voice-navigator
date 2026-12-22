import type { FieldState } from "@/core/form-engine";
import { Icon, type IconName } from "./Icon";
import { states } from "./messages";

const ICONS: Record<FieldState, IconName> = {
  confirmed: "check", pending: "question", needs_review: "question", needs_clarification: "question", unanswered: "dash", deferred: "clock", declined: "dash", undetermined: "dash", not_applicable: "dash", manual: "pencil", external: "pencil", unsupported: "dash",
};

/** State of an answer: always in words, with a sign and a color to find it faster. */
export function StatusPill({ state }: { state: FieldState }) {
  const s = states[state];
  return <span className={`pill ${s.tone}`}><Icon name={ICONS[state]} size={15} />{s.label}</span>;
}

import type { FieldState } from "@/core/form-engine";
import { states } from "./messages";

export function StatusPill({ state }: { state: FieldState }) {
  const s = states[state];
  return <span className={`pill ${s.tone}`}>{s.label}</span>;
}

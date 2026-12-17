import type { ApplicationView, FieldView, GroupView, PersonView, StepView } from "../application/view";
import { voiceSupport } from "./grounding";
import { type Batch, batchOf, type ConfirmationPlan, IMMEDIATE_ONLY, MAX_BATCH, policyOf } from "./policy";

/** Lookup helpers over the projected view. */
export interface ViewIndex {
  view: ApplicationView;
  fields: Map<string, FieldView>;
  groups: Map<string, GroupView>;
  people: PersonView[];
  /** The person a question is about. */
  personOf: (f: FieldView) => PersonView | null;
}

export function indexView(view: ApplicationView): ViewIndex {
  const groups = new Map(view.sections.flatMap((s) => s.groups).map((g) => [g.groupId, g]));
  const records = new Map([...groups.values()].flatMap((g) => g.records).map((r) => [r.recordId, r]));
  const fields = new Map([...view.sections.flatMap((s) => s.fields), ...[...records.values()].flatMap((r) => r.fields)].map((f) => [f.key, f]));
  const personOf = (f: FieldView): PersonView | null => {
    for (let id = f.address.recordId; id !== null; id = records.get(id)?.parentId ?? null) {
      const p = view.people.find((x) => x.recordId === id);
      if (p) return p;
    }
    return null;
  };
  return { view, fields, groups, people: view.people, personOf };
}

/** What the conversation is about right now. Built from the engine's plan; never invented. */
export type Step =
  | { id: string; kind: "answer"; field: FieldView; /** Only one part of the answer is asked for. */ part?: { key: string; ask: string } }
  /** `items`: several answers read back together; `field` is the first of them and `candidateId` names the whole set. */
  | { id: string; kind: "confirm"; field: FieldView; candidateId: string; display: string; items?: ConfirmItem[] }
  | { id: string; kind: "review"; field: FieldView; previous: string }
  | { id: string; kind: "add" | "more"; group: GroupView; prompt: string; /** Plain yes adds a record for this person (null: no person needed). */ yesAdds: { parentId: string | null; tag: string | null } | null }
  | { id: "done"; kind: "done" };

export interface ConfirmItem {
  field: FieldView;
  candidateId: string;
  display: string;
  label: string;
  words: readonly string[];
}

export interface StepOptions {
  plan?: ConfirmationPlan;
  /** A pending answer the user is changing right now: ask it instead of reading it back. */
  editing?: string | null;
  /** Doubtful answers and corrections: always confirmed on their own. */
  alone?: ReadonlySet<string>;
  /** A question the user asked to change or go back to. */
  focusKey: string | null;
  /** A confirmed answer the user asked to change: only this one may be asked again. */
  reopened: string | null;
  /** Continue with this person's questions first. */
  personId: string | null;
  /** Questions left for the screen during this conversation. */
  onScreen: ReadonlySet<string>;
}

const fieldStep = (f: FieldView): Step =>
  f.pending ? { id: `confirm:${f.pending.candidateId}`, kind: "confirm", field: f, candidateId: f.pending.candidateId, display: f.pending.display } : { id: `answer:${f.key}`, kind: "answer", field: f };

function groupStep(ix: ViewIndex, s: Extract<StepView, { groupId: string }>): Step {
  const g = ix.groups.get(s.groupId)!;
  const tag = s.tag ?? g.addTag;
  const missing = s.missingOptions.length ? ` Still to list: ${s.missingOptions.join(", ")}.` : "";
  if (s.kind === "more_records") return { id: `more:${g.groupId}`, kind: "more", group: g, prompt: g.morePrompt, yesAdds: null };
  if (g.isPeople) {
    if (s.tag && ix.view.speakerIsPrimary) return { id: `add:${g.groupId}:${s.tag}`, kind: "add", group: g, prompt: "Shall I list you first in the household?", yesAdds: { parentId: null, tag: s.tag } };
    return { id: `add:${g.groupId}:${s.tag}`, kind: "add", group: g, prompt: s.tag ? "Who should be listed first in the household?" : g.morePrompt, yesAdds: null };
  }
  const people = g.people.map((id) => ix.people.find((p) => p.recordId === id)!);
  if (!g.needsPerson) return { id: `add:${g.groupId}`, kind: "add", group: g, prompt: `Shall I add ${g.itemLabel} now?${missing}`, yesAdds: { parentId: null, tag } };
  if (people.length === 1) return { id: `add:${g.groupId}`, kind: "add", group: g, prompt: `Shall I add ${g.itemLabel} for ${people[0]!.isPrimary && ix.view.speakerIsPrimary ? "you" : people[0]!.label}?${missing}`, yesAdds: { parentId: people[0]!.recordId, tag } };
  return { id: `add:${g.groupId}`, kind: "add", group: g, prompt: `Let's add ${g.itemLabel}. Who is it for: ${people.map((p) => p.label).join(", ")}?${missing}`, yesAdds: null };
}

/**
 * The current step: what the user asked for, if it is still open; otherwise
 * the first item of the engine's plan that can be done by voice. Order and
 * applicability always come from the plan.
 */
export function currentStep(ix: ViewIndex, o: StepOptions): Step {
  const plan = o.plan ?? IMMEDIATE_ONLY;
  const byVoice = (f: FieldView) => voiceSupport(f) === "voice" && policyOf(plan, f.address.fieldId) !== "manual_only" && !o.onScreen.has(f.key);
  if (o.editing) {
    const f = ix.fields.get(o.editing);
    if (f?.pending && byVoice(f)) return { id: `answer:${f.key}`, kind: "answer", field: f };
  }
  const focus = o.focusKey ? ix.fields.get(o.focusKey) : undefined;
  const asked = focus && !["not_applicable", "undetermined"].includes(focus.state) && voiceSupport(focus) === "voice" && (focus.pending || focus.state !== "confirmed" || o.reopened === focus.key) ? focus : null;
  // A confirmed answer the user asked to change. Nobody else leads away from a started group, and it goes on afterwards.
  if (asked && asked.confirmed !== null && o.reopened === asked.key) return fieldStep(asked);
  // A started group comes first: its next question, or the read-back of all its answers. Nothing else, no
  // other person and no follow-up question is entered before it is confirmed.
  const open = openBatch(ix, plan, byVoice, o.alone ?? new Set());
  if (open) return open;
  if (asked) return fieldStep(asked);
  const possible = ix.view.steps.filter((s) => !("key" in s) || byVoice(ix.fields.get(s.key)!));
  const waits = (s: StepView) => "key" in s && s.kind === "confirm" && policyOf(plan, ix.fields.get(s.key)!.address.fieldId) === "confirm_on_review";
  // Answers for the review come after everything else, but they do come.
  const usable = [...possible.filter((s) => !waits(s)), ...possible.filter(waits)];
  const mine = o.personId ? usable.filter((s) => "key" in s && ix.personOf(ix.fields.get(s.key)!)?.recordId === o.personId) : [];
  const s = mine[0] ?? usable[0];
  if (!s) return { id: "done", kind: "done" };
  if (!("key" in s)) return groupStep(ix, s);
  const f = ix.fields.get(s.key)!;
  // An answer that names a removed person can't be kept: ask again.
  if (s.kind === "review" && !f.reviewReasons.includes("INVALID_REFERENCE") && f.previous !== null) return { id: `review:${f.key}`, kind: "review", field: f, previous: f.previous };
  if (s.kind === "confirm" && f.pending) return fieldStep(f);
  return { id: `answer:${f.key}`, kind: "answer", field: f };
}

function openBatch(ix: ViewIndex, plan: ConfirmationPlan, byVoice: (f: FieldView) => boolean, alone: ReadonlySet<string>): Step | null {
  for (const pending of ix.fields.values()) {
    if (!pending.pending || !byVoice(pending) || alone.has(pending.key)) continue;
    const batch = batchOf(plan, pending.address.fieldId);
    if (!batch) continue;
    const at = (fieldId: string) => ix.fields.get(pending.address.recordId ? `${pending.address.recordId}/${fieldId}` : fieldId);
    const fields = batch.items.map((i) => at(i.field));
    const items = waiting(batch, fields, byVoice, alone);
    const next = items.length < MAX_BATCH ? fields.find((f, n) => f && f.state === "unanswered" && byVoice(f) && n > fields.findIndex((x) => x?.pending)) : undefined;
    if (next) return { id: `answer:${next.key}`, kind: "answer", field: next };
    if (items.length >= 2) {
      const ids = items.map((i) => i.candidateId).join("+");
      return { id: `confirm:${ids}`, kind: "confirm", field: items[0]!.field, candidateId: ids, display: items.map((i) => i.display).join("; "), items };
    }
    if (items.length === 1) return fieldStep(items[0]!.field);
  }
  return null;
}
const waiting = (batch: Batch, fields: readonly (FieldView | undefined)[], byVoice: (f: FieldView) => boolean, alone: ReadonlySet<string>): ConfirmItem[] =>
  fields.flatMap((f, n) => (f?.pending && byVoice(f) && !alone.has(f.key) ? [{ field: f, candidateId: f.pending.candidateId, display: f.pending.display, label: batch.items[n]!.label, words: batch.items[n]!.words }] : []));

/** Planned questions that this conversation leaves for the screen. */
export const screenOnly = (ix: ViewIndex, onScreen: ReadonlySet<string>, plan: ConfirmationPlan = IMMEDIATE_ONLY): FieldView[] =>
  ix.view.steps.flatMap((s) => ("key" in s && (onScreen.has(s.key) || voiceSupport(ix.fields.get(s.key)!) === "screen" || policyOf(plan, ix.fields.get(s.key)!.address.fieldId) === "manual_only") ? [ix.fields.get(s.key)!] : []));

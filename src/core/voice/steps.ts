import type { ApplicationView, FieldView, GroupView, PersonView, StepView } from "../application/view";
import { voiceSupport } from "./grounding";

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
  | { id: string; kind: "answer"; field: FieldView }
  | { id: string; kind: "confirm"; field: FieldView; candidateId: string; display: string }
  | { id: string; kind: "review"; field: FieldView; previous: string }
  | { id: string; kind: "add" | "more"; group: GroupView; prompt: string; /** Plain yes adds a record for this person (null: no person needed). */ yesAdds: { parentId: string | null; tag: string | null } | null }
  | { id: "done"; kind: "done" };

export interface StepOptions {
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
    if (s.tag && ix.view.speakerIsPrimary) return { id: `add:${g.groupId}:${s.tag}`, kind: "add", group: g, prompt: "The first person on the form is called Person 1. Shall I list you as Person 1?", yesAdds: { parentId: null, tag: s.tag } };
    return { id: `add:${g.groupId}:${s.tag}`, kind: "add", group: g, prompt: s.tag ? "Who should be listed first on the application, as Person 1?" : g.morePrompt, yesAdds: null };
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
  if (o.focusKey) {
    const f = ix.fields.get(o.focusKey);
    if (f && !["not_applicable", "undetermined"].includes(f.state) && voiceSupport(f) === "voice" && (f.pending || f.state !== "confirmed" || o.reopened === f.key)) return fieldStep(f);
  }
  const usable = ix.view.steps.filter((s) => !("key" in s) || (!o.onScreen.has(s.key) && voiceSupport(ix.fields.get(s.key)!) === "voice"));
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

/** Planned questions that this conversation leaves for the screen. */
export const screenOnly = (ix: ViewIndex, onScreen: ReadonlySet<string>): FieldView[] =>
  ix.view.steps.flatMap((s) => ("key" in s && (onScreen.has(s.key) || voiceSupport(ix.fields.get(s.key)!) === "screen") ? [ix.fields.get(s.key)!] : []));

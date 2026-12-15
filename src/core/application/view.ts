import {
  activeRecords, allAddresses, answerKey, type Applicability, calculateProgress, createEvaluator, displayValue, type FieldAddress, type FieldDef, fieldState, type FieldState, type FieldValue, type FormRegistry,
  type FormState, getAnswer, type ImplementationStatus, isRequired, openIssuesFor, planQuestions, projectReview, questionText, recordLabel, recordNumber, referenceChoices, reviewFlags, sourceFor,
} from "../form-engine";

/**
 * Everything the application UI shows, as plain serializable data. All rules,
 * wording, states and counts come from the form engine here; components only
 * render. Nothing in this file knows a particular form.
 */
export interface FieldView {
  key: string;
  address: FieldAddress;
  sectionId: string;
  dataType: FieldDef["dataType"];
  question: string;
  /** The question says "you": it is about the person who is answering. */
  aboutSpeaker: boolean;
  help: string | null;
  choices: { value: string; label: string }[];
  /** Input rules the renderer needs; the engine still checks everything. */
  input: { grossOnly: boolean; partialDate: boolean; exclusive: string[]; maxLength: number | null };
  required: boolean;
  /** Names are read back letter by letter. */
  spellBack: boolean;
  state: FieldState;
  /** Current confirmed value. A kept value that needs review is in `previous` instead. */
  confirmed: string | null;
  previous: string | null;
  pending: { candidateId: string; display: string } | null;
  /** Confirmed or pending value, to start a correction from. */
  editable: FieldValue | null;
  reviewReasons: ("INVALID_REFERENCE" | "BRANCH_REACTIVATED" | "PRIMARY_PERSON_CHANGED")[];
  /** "Does not apply" wording, only where the printed question allows it. */
  notApplicableLabel: string | null;
  /** The person said the printed condition doesn't hold; the rules alone would still ask. */
  statedNotApplicable: boolean;
  printed: { page: number; question: string } | null;
  openIssues: string[];
}

export interface RecordView {
  recordId: string;
  groupId: string;
  parentId: string | null;
  /** Person the record belongs to, or the record's own name. */
  label: string;
  number: number;
  applicability: Applicability;
  fields: FieldView[];
}

export interface PersonView {
  recordId: string;
  number: number;
  isPrimary: boolean;
  /** Null until known. */
  name: string | null;
  label: string;
  relationship: string | null;
  /** Questions about this person that still need something from the user. */
  open: number;
}

export interface GroupView {
  groupId: string;
  sectionId: string;
  label: string;
  itemLabel: string;
  morePrompt: string;
  applicability: Applicability;
  implementation: ImplementationStatus;
  status: "open" | "complete" | "deferred";
  /** True for the group that lists people. */
  isPeople: boolean;
  /** Records belong to a person, who must be chosen when one is added. */
  needsPerson: boolean;
  /** People who may be chosen. */
  people: string[];
  /** Tag a new record must have, when a required one is missing. */
  missingTag: string | null;
  addTag: string | null;
  deliberateSelection: boolean;
  records: RecordView[];
}

export interface SectionView {
  sectionId: string;
  title: string;
  /** Title up to the colon, for navigation. */
  shortTitle: string;
  isAppendix: boolean;
  applicability: Applicability;
  implementation: ImplementationStatus;
  notes: string | null;
  required: number;
  confirmed: number;
  complete: boolean;
  /** Counts by state over every question of the section. */
  counts: Partial<Record<FieldState, number>>;
  fields: FieldView[];
  groups: GroupView[];
}

export type StepView =
  | { kind: "answer" | "confirm" | "review"; sectionId: string; key: string; needsClarification: boolean }
  | { kind: "add_record" | "more_records"; sectionId: string; groupId: string; text: string; tag: string | null; missingOptions: string[] };

export interface ApplicationView {
  formId: string;
  schemaVersion: string;
  formTitle: string;
  formRevision: string;
  revision: number;
  /** First name to recognize the application by: Person 1, otherwise the contact person. Null until known. */
  applicantName: string | null;
  sections: SectionView[];
  people: PersonView[];
  /** The person answering is confirmed to be the primary person. */
  speakerIsPrimary: boolean;
  /** Question that holds a person's relationship to the primary person. */
  relationshipFieldId: string | null;
  /** The current question, then everything else still to ask. */
  steps: StepView[];
  progress: { required: number; confirmed: number; percent: number | null };
  /** Kept values that are not part of the application now. */
  inactive: { label: string; value: string; reason: "not_applicable" | "record_removed" | "replaced" }[];
}

const OPEN_STATES: FieldState[] = ["unanswered", "pending", "needs_review", "needs_clarification"];

export function projectApplication(registry: FormRegistry, state: FormState): ApplicationView {
  const evaluator = createEvaluator(registry, state);
  const progress = calculateProgress(registry, state);
  const people = registry.form.parties?.people;

  const fieldView = (address: FieldAddress): FieldView => {
    const f = registry.field(address.fieldId)!;
    const a = getAnswer(state, address);
    const what = fieldState(registry, state, address, evaluator);
    const live = what !== "not_applicable";
    const flags = reviewFlags(registry, state, address, evaluator);
    const show = (v: FieldValue) => displayValue(registry, state, f, v);
    const printed = sourceFor(registry, state, address);
    const value = a.candidate?.value ?? a.confirmed?.value ?? null;
    return {
      key: answerKey(address),
      address,
      sectionId: f.section,
      dataType: f.dataType,
      question: questionText(registry, state, address, evaluator),
      aboutSpeaker: f.question.self !== undefined && questionText(registry, state, address, evaluator) === f.question.self,
      help: f.help ?? null,
      choices:
        f.dataType === "record_refs"
          ? referenceChoices(registry, state, f, evaluator).map((id) => ({ value: id, label: recordLabel(registry, state, id) }))
          : f.dataType === "boolean"
            ? [{ value: "yes", label: "Yes" }, { value: "no", label: "No" }]
            : (f.options ?? []).map(({ value: v, label }) => ({ value: v, label })),
      input: { grossOnly: f.validation.moneyBasis === "gross", partialDate: f.validation.datePrecision === "partial", exclusive: (f.options ?? []).filter((o) => o.exclusive).map((o) => o.value), maxLength: f.validation.maxLength ?? null },
      required: isRequired(registry, evaluator, address),
      spellBack: f.confirmation === "explicit_spelled",
      state: what,
      confirmed: live && a.confirmed && !flags.length ? show(a.confirmed.value) : null,
      previous: !flags.length ? null : a.confirmed ? show(a.confirmed.value) : a.reason,
      pending: live && a.candidate ? { candidateId: a.candidate.candidateId, display: show(a.candidate.value) } : null,
      editable: live ? value : null,
      reviewReasons: flags.map((x) => x.code),
      notApplicableLabel: f.statedPrecondition ?? null,
      statedNotApplicable: a.status === "not_applicable" && !flags.length && evaluator.field(address) === "applicable",
      printed: printed ? { page: printed.page, question: printed.question } : null,
      openIssues: live && what !== "undetermined" ? openIssuesFor(registry, state, address).map((i) => i.text) : [],
    };
  };

  const fields = new Map(allAddresses(registry, state).map((at) => [answerKey(at), fieldView(at)]));
  const inRecord = (recordId: string) => [...fields.values()].filter((f) => f.address.recordId === recordId);
  const steps = planQuestions(registry, state).map((i): StepView =>
    "address" in i
      ? { kind: i.kind, sectionId: i.section, key: answerKey(i.address), needsClarification: i.kind === "answer" && i.needsClarification }
      : { kind: i.kind, sectionId: i.section, groupId: i.groupId, text: i.text, tag: i.kind === "add_record" ? i.tag : null, missingOptions: i.kind === "add_record" ? optionLabels(registry, i.groupId, i.missingOptions) : [] },
  );

  const personRecords = people ? [...activeRecords(state, people.group)].sort((a, b) => recordNumber(registry, state, a.recordId) - recordNumber(registry, state, b.recordId)) : [];
  /** The person at the top of a record's ancestry. */
  const ownerOf = (recordId: string): string => {
    const r = state.records[recordId]!;
    return r.parentId === null ? recordId : ownerOf(r.parentId);
  };
  const open = new Map<string, number>();
  for (const f of fields.values()) {
    if (f.address.recordId !== null && OPEN_STATES.includes(f.state)) {
      const id = ownerOf(f.address.recordId);
      open.set(id, (open.get(id) ?? 0) + 1);
    }
  }

  const groupView = (groupId: string): GroupView => {
    const g = registry.group(groupId)!;
    const records = groupId === people?.group ? personRecords : activeRecords(state, groupId);
    const missing = (g.requiredTags ?? []).find((t) => !records.some((r) => r.tag === t)) ?? null;
    return {
      groupId, sectionId: g.section, label: g.label, itemLabel: g.itemLabel, morePrompt: g.morePrompt, applicability: evaluator.group(groupId), implementation: g.implementation,
      status: evaluator.collectionComplete(groupId) ? "complete" : state.collections[groupId] === "deferred" ? "deferred" : "open",
      isPeople: groupId === people?.group,
      needsPerson: !!people && g.parent === people.group,
      people: people && g.parent === people.group ? personRecords.filter((p) => evaluator.newRecord(groupId, p.recordId) !== "not_applicable").map((p) => p.recordId) : [],
      missingTag: missing,
      addTag: missing ?? (g.tags ?? []).find((t) => !g.uniqueTags?.includes(t)) ?? null,
      deliberateSelection: g.deliberateSelection ?? false,
      records: records.map((r) => ({ recordId: r.recordId, groupId, parentId: r.parentId, label: recordLabel(registry, state, r.recordId), number: recordNumber(registry, state, r.recordId), applicability: evaluator.record(r.recordId), fields: inRecord(r.recordId) })),
    };
  };

  const firstName = (at: FieldAddress | null): string | null => {
    const v = at && getAnswer(state, at).confirmed?.value;
    return typeof v === "string" ? v : null;
  };
  const person1 = personRecords.find((r) => r.tag === people?.primaryTag);
  const nameField = person1 && registry.groupFields(person1.groupId).find((f) => f.dataType === "person_name");
  const contactField = registry.form.parties?.contact.nameField;
  const applicantName = firstName(person1 && nameField ? { fieldId: nameField.id, recordId: person1.recordId } : null) ?? firstName(contactField ? { fieldId: contactField, recordId: null } : null);
  const inactiveLabel = (at: FieldAddress) => `${at.recordId ? `${recordLabel(registry, state, at.recordId)}: ` : ""}${sourceFor(registry, state, at)?.label ?? registry.field(at.fieldId)!.question.default}`;
  return {
    formId: registry.form.formId, schemaVersion: registry.form.schemaVersion,
    formTitle: registry.form.title,
    formRevision: registry.form.revision,
    revision: state.revision,
    applicantName,
    sections: registry.sections.all.map((s): SectionView => {
      const p = progress.sections.find((x) => x.sectionId === s.id)!;
      const own = [...fields.values()].filter((f) => f.sectionId === s.id);
      const counts: SectionView["counts"] = {};
      for (const f of own) counts[f.state] = (counts[f.state] ?? 0) + 1;
      return {
        sectionId: s.id, title: s.title, shortTitle: s.title.split(":")[0]!, isAppendix: s.applicability.op !== "always", applicability: evaluator.section(s.id), implementation: s.implementation, notes: s.notes ?? null,
        required: p.required, confirmed: p.confirmed, complete: p.complete, counts,
        fields: own.filter((f) => f.address.recordId === null),
        groups: registry.form.groups.filter((g) => g.section === s.id).map((g) => groupView(g.id)),
      };
    }),
    people: personRecords.map((r): PersonView => {
      const rel = people!.relationshipField ? fields.get(answerKey({ fieldId: people!.relationshipField, recordId: r.recordId })) : undefined;
      const label = recordLabel(registry, state, r.recordId);
      const number = recordNumber(registry, state, r.recordId);
      const named = registry.groupFields(r.groupId).some((f) => f.dataType === "person_name" && (getAnswer(state, { fieldId: f.id, recordId: r.recordId }).confirmed ?? getAnswer(state, { fieldId: f.id, recordId: r.recordId }).candidate));
      return { recordId: r.recordId, number, isPrimary: r.tag === people!.primaryTag, name: named ? label : null, label: named ? label : `Person ${number}`, relationship: rel?.confirmed ?? null, open: open.get(r.recordId) ?? 0 };
    }),
    speakerIsPrimary: !!people && evaluator.rule(people.selfWhen, null).result === "true",
    relationshipFieldId: people?.relationshipField ?? null,
    steps,
    progress: { required: progress.required, confirmed: progress.confirmed, percent: progress.percentOfKnownRequired },
    inactive: projectReview(registry, state).inactive.map((x) => ({ label: inactiveLabel(x.address), value: x.value, reason: x.reason })),
  };
}

function optionLabels(registry: FormRegistry, groupId: string, options: string[]): string[] {
  const field = registry.field(registry.group(groupId)?.coversSelection?.field ?? "");
  return options.map((v) => field?.options?.find((o) => o.value === v)?.label ?? v);
}

import { describe, expect, it } from "vitest";
import {
  activeRecords, addRecord, affectedBy, calculateProgress, confirmAnswer, createEvaluator, createFormRegistry, createFormState, FormDefinitionError, getAnswer,
  nextQuestion, normalizeValue, planQuestions, projectReview, proposeAnswer, rejectCandidate, removeRecord, requestClarification, setAside, setCollection, validateValue,
} from "@/core/form-engine";
import { scenario } from "@forms/ohio-medicaid/2025-11/synthetic-application";

/** A tiny unrelated form: the engine has no Ohio knowledge. */
const opts = (...v: string[]) => v.map((value) => ({ value, label: value, printedOnForm: true }));
const f = (id: string, dataType: string, extra: Record<string, unknown> = {}) => ({
  id, formId: "clinic", schemaVersion: "1", section: "main", scope: { kind: "application" }, dataType, origin: "official", sources: [{ page: 1, question: id, label: id }],
  question: { default: `${id}?` }, validation: {}, applicability: { op: "always" }, requirement: "required", collectionMode: "conversational", confirmation: "explicit", implementation: "implemented", ...extra,
});
const inVisit = { scope: { kind: "group", groupId: "visit" } };
const clinic = (over: Record<string, unknown> = {}) => ({
  formId: "clinic", title: "Clinic intake", revision: "1", schemaVersion: "1", pageCount: 1,
  sections: [
    { id: "main", title: "Main", pages: [1], applicability: { op: "always" }, implementation: "implemented" },
    { id: "extra", title: "Extra", pages: [1], applicability: { op: "anyRecord", group: "visit", where: { op: "eq", field: "visit.urgent", value: true } }, implementation: "defined_only" },
  ],
  groups: [{ id: "visit", section: "main", label: "Visits", itemLabel: "a visit", applicability: { op: "eq", field: "a.seen", value: true }, minRecords: 1, physicalCapacity: 1, idPrefix: "v", morePrompt: "More visits?", implementation: "implemented", sources: [{ page: 1, question: "v", label: "v" }] }],
  fields: [
    f("a.seen", "boolean"),
    f("a.allergies", "multi_select", { options: [...opts("none", "pollen", "nuts")].map((o) => (o.value === "none" ? { ...o, exclusive: true } : o)) }),
    f("a.reaction", "text", { applicability: { op: "containsAny", field: "a.allergies", values: ["pollen", "nuts"] } }),
    f("a.severity", "enum", { options: opts("mild", "severe"), applicability: { op: "exists", field: "a.reaction" } }),
    f("a.nickname", "person_name", { requirement: "optional" }),
    f("visit.urgent", "boolean", inVisit),
    f("visit.cost", "money", inVisit),
    f("x.detail", "text", { section: "extra", implementation: "defined_only" }),
  ],
  ...over,
});
const reg = createFormRegistry(clinic());
const at = (fieldId: string, recordId: string | null = null) => ({ fieldId, recordId });
const prov = { provenance: { source: "developer_test" as const } };

describe("registry validation", () => {
  const issuesOf = (input: unknown) => {
    try {
      createFormRegistry(input);
      return [];
    } catch (e) {
      return (e as FormDefinitionError).issues;
    }
  };
  const withFields = (...extra: unknown[]) => clinic({ fields: [...(clinic().fields as unknown[]), ...extra] });

  it("reports unknown fields, groups, options and sections", () => {
    expect(issuesOf(withFields(f("b.x", "text", { applicability: { op: "eq", field: "nope.field", value: true } })))).toEqual(["field b.x: unknown field nope.field"]);
    expect(issuesOf(withFields(f("b.x", "text", { applicability: { op: "countAtLeast", group: "nope", count: 1 } })))).toEqual(["field b.x: unknown group nope"]);
    expect(issuesOf(withFields(f("b.x", "text", { applicability: { op: "eq", field: "a.severity", value: "awful" } })))).toEqual(['field b.x: a.severity has no option "awful"']);
    expect(issuesOf(withFields(f("b.x", "text", { section: "nope" })))).toEqual(["field b.x: unknown section nope"]);
  });
  it("rejects duplicate IDs, impossible comparisons and unreachable scopes", () => {
    expect(issuesOf(withFields(f("a.seen", "boolean")))).toContain("duplicate field ID: a.seen");
    expect(issuesOf(withFields(f("b.x", "text", { applicability: { op: "eq", field: "a.seen", value: "yes" } })))[0]).toMatch(/cannot equal "yes"/);
    expect(issuesOf(withFields(f("b.x", "text", { applicability: { op: "contains", field: "a.seen", value: "x" } })))[0]).toMatch(/needs a multi_select/);
    expect(issuesOf(withFields(f("b.x", "text", { applicability: { op: "eq", field: "visit.urgent", value: true } })))[0]).toMatch(/use a collection predicate/);
  });
  it("detects dependency cycles between fields, and through groups and sections", () => {
    const a = f("b.a", "boolean", { applicability: { op: "eq", field: "b.b", value: true } });
    const b = f("b.b", "boolean", { applicability: { op: "eq", field: "b.a", value: true } });
    expect(issuesOf(withFields(a, b))).toEqual(["dependency cycle: field:b.a -> field:b.b -> field:b.a"]);
    const viaGroup = clinic();
    viaGroup.fields = (viaGroup.fields as ReturnType<typeof f>[]).map((x) => (x.id === "a.seen" ? { ...x, applicability: { op: "countAtLeast", group: "visit", count: 1 } } : x));
    expect(issuesOf(viaGroup)[0]).toMatch(/dependency cycle/);
  });
  it("rejects executable or unknown rules, and conversational sensitive fields", () => {
    expect(issuesOf(withFields(f("b.x", "text", { applicability: "answers.a === true" }))).length).toBeGreaterThan(0);
    expect(issuesOf(withFields(f("b.x", "text", { applicability: { op: "eval", code: "1" } }))).length).toBeGreaterThan(0);
    expect(issuesOf(withFields(f("b.id", "sensitive_id")))).toContain("field b.id: sensitive_id must be manual_only or external_party");
  });
  it("lists what a field affects, transitively", () => {
    expect(affectedBy(reg.graph, "a.allergies")).toEqual(["field:a.reaction", "field:a.severity"]);
    expect(affectedBy(reg.graph, "visit.urgent")).toEqual(["field:x.detail", "section:extra"]);
  });
});

describe("three-valued rules", () => {
  it("an unanswered dependency is undetermined, not false", () => {
    const s = scenario(reg);
    expect(createEvaluator(reg, s.state).field(at("a.reaction"))).toBe("undetermined");
    expect(createEvaluator(reg, s.set("a.allergies", ["none"]).state).field(at("a.reaction"))).toBe("not_applicable");
    expect(createEvaluator(reg, s.set("a.allergies", ["nuts"]).state).field(at("a.reaction"))).toBe("applicable");
  });
  it("deferred and declined dependencies stay undetermined for comparisons", () => {
    for (const as of ["deferred", "declined"] as const) {
      const r = setAside(reg, createFormState(reg), at("a.allergies"), as);
      expect(r.ok && createEvaluator(reg, r.state).field(at("a.reaction"))).toBe("undetermined");
    }
  });
  it("NOT of unknown is unknown; AND/OR follow three-valued logic", () => {
    const e = createEvaluator(reg, scenario(reg).set("a.seen", false).state);
    const u = { op: "contains", field: "a.allergies", value: "nuts" } as const;
    const no = { op: "eq", field: "a.seen", value: true } as const;
    expect(e.rule({ op: "not", rule: u }, null).result).toBe("unknown");
    expect(e.rule({ op: "and", rules: [u, no] }, null).result).toBe("false");
    expect(e.rule({ op: "or", rules: [u, no] }, null).result).toBe("unknown");
    expect(e.rule({ op: "or", rules: [u, { op: "not", rule: no }] }, null).result).toBe("true");
    expect(e.rule({ op: "neq", field: "a.seen", value: true }, null).result).toBe("true");
  });
  it("exists: unanswered is unknown, declined is false", () => {
    const s = scenario(reg).set("a.allergies", ["nuts"]);
    expect(createEvaluator(reg, s.state).field(at("a.severity"))).toBe("undetermined");
    const r = setAside(reg, s.state, at("a.reaction"), "declined");
    expect(r.ok && createEvaluator(reg, r.state).field(at("a.severity"))).toBe("not_applicable");
  });
  it("collection predicates wait until the list is complete, unless a record already decides", () => {
    const s = scenario(reg).set("a.seen", true);
    const v1 = s.add("visit");
    s.set("visit.urgent", false, v1);
    expect(createEvaluator(reg, s.state).section("extra")).toBe("undetermined");
    expect(createEvaluator(reg, s.close("visit").state).section("extra")).toBe("not_applicable");
    const v2 = s.add("visit"); // reopens the list
    expect(createEvaluator(reg, s.state).section("extra")).toBe("undetermined");
    expect(createEvaluator(reg, s.set("visit.urgent", true, v2).state).section("extra")).toBe("applicable");
    const every = { op: "allRecords", group: "visit", where: { op: "eq", field: "visit.urgent", value: true } } as const;
    expect(createEvaluator(reg, s.state).rule(every, null).result).toBe("false");
  });
  it("pending values only preview a branch", () => {
    const s = scenario(reg).propose("a.allergies", ["nuts"]);
    expect(createEvaluator(reg, s.state).field(at("a.reaction"))).toBe("undetermined");
    expect(createEvaluator(reg, s.state, "preview").field(at("a.reaction"))).toBe("applicable");
  });
  it("explains a result", () => {
    const { applicability, trace } = createEvaluator(reg, scenario(reg).set("a.allergies", ["nuts"]).state).explain(at("a.reaction"));
    expect(applicability).toBe("applicable");
    expect(trace.at(-1)).toMatchObject({ op: "field a.reaction", result: "true", detail: 'a.allergies contains any of pollen, nuts (is ["nuts"])' });
  });
});

describe("values", () => {
  const field = (dataType: string, extra: Record<string, unknown> = {}) => createFormRegistry(clinic({ fields: [...(clinic().fields as unknown[]), f("t.v", dataType, extra)] })).field("t.v")!;
  const norm = (dataType: string, raw: unknown, extra?: Record<string, unknown>) => normalizeValue(field(dataType, extra), raw);
  const ok = (value: unknown) => ({ ok: true, value });
  const no = (code: string) => expect.objectContaining({ ok: false, code });

  it.each(["boolean", "integer", "money", "date", "text", "phone"])("'I don't know' for %s is never a value", (t) => {
    expect(norm(t, "I don't know")).toEqual(no("UNKNOWN_VALUE"));
    expect(norm(t, "")).toEqual(no("EMPTY"));
    expect(norm(t, null)).toEqual(no("EMPTY"));
  });
  it.each(["02/30/2024", "2023-02-29", "13/01/2020", "2020-00-10", "yesterday"])("invalid date %s", (d) => expect(norm("date", d)).toEqual(no("INVALID_DATE")));
  it("dates: US and ISO order, no guessed century, partial only where allowed", () => {
    expect(norm("date", "2/29/2024")).toEqual(ok("2024-02-29"));
    expect(norm("date", "2024-2-9")).toEqual(ok("2024-02-09"));
    expect(norm("date", "3/4/88")).toEqual(no("AMBIGUOUS_DATE"));
    expect(norm("date", "2006")).toEqual(no("AMBIGUOUS_DATE"));
    expect(norm("date", "6/2006", { validation: { datePrecision: "partial" } })).toEqual(ok("2006-06"));
  });
  it("dates compare with the supplied asOf, never a clock", () => {
    const d = field("date", { validation: { notFuture: true } });
    const state = createFormState(reg);
    expect(validateValue(d, "2030-01-01", { state, asOf: "2026-12-15" })).toBe("DATE_IN_FUTURE");
    expect(validateValue(d, "2020-01-01", { state, asOf: "2026-12-15" })).toBeNull();
    expect(validateValue(d, "2020-01-01", { state })).toBe("AS_OF_REQUIRED");
  });
  it.each(["12k", "1e3", "1,2,3", "ten", "1.5.2", NaN, Infinity, "$"])("invalid number %s", (n) => {
    expect(norm("decimal", n)).toMatchObject({ ok: false });
    expect(norm("money", n)).toMatchObject({ ok: false });
  });
  it("integers reject decimals; money keeps cents exactly and keeps zero", () => {
    expect(norm("integer", "2.5")).toEqual(no("INVALID_FORMAT"));
    expect(norm("money", "$1,234.56")).toEqual(ok({ currency: "USD", cents: 123456 }));
    expect(norm("money", "10.999")).toEqual(no("INVALID_FORMAT"));
    expect(norm("money", 0)).toEqual(ok({ currency: "USD", cents: 0 }));
  });
  it("phone, email, state and address", () => {
    expect(norm("phone", "1 (614) 555-0100")).toEqual(ok("+16145550100"));
    expect(norm("phone", "555-0100")).toEqual(no("INVALID_FORMAT"));
    expect(norm("email", "a@b")).toEqual(no("INVALID_FORMAT"));
    expect(norm("email", "a.b@example.org")).toEqual(ok("a.b@example.org"));
    expect(norm("text", "ohio", { validation: { format: "us_state" } })).toEqual(ok("OH"));
    expect(norm("address", { line1: "1 A St", city: "Dayton", state: "Ohio", zip: "454021234" })).toEqual(ok({ line1: "1 A St", unit: null, city: "Dayton", state: "OH", zip: "45402-1234", county: null }));
    expect(norm("address", { line1: "1 A St", city: "Dayton", state: "OH" })).toEqual({ ok: false, code: "INVALID_FORMAT", needsClarification: true });
  });
  it("multi-select: form order, no duplicates, exclusive options", () => {
    const a = reg.field("a.allergies")!;
    expect(normalizeValue(a, ["nuts", "pollen", "nuts"])).toEqual(ok(["pollen", "nuts"]));
    expect(normalizeValue(a, ["cats"])).toEqual(no("INVALID_OPTION"));
    expect(normalizeValue(a, [])).toEqual(no("EMPTY"));
    expect(validateValue(a, ["none", "nuts"], { state: createFormState(reg) })).toBe("EXCLUSIVE_OPTION");
  });
});

describe("answer lifecycle", () => {
  it("a proposal is never a confirmation, and only the shown candidate can be confirmed", () => {
    const p = proposeAnswer(reg, createFormState(reg), at("a.seen"), "yes", prov);
    if (!p.ok) throw new Error(p.code);
    expect(getAnswer(p.state, at("a.seen"))).toMatchObject({ status: "proposed", confirmed: null });
    expect(confirmAnswer(reg, p.state, at("a.seen"), "cand_9999")).toMatchObject({ ok: false, code: "CANDIDATE_MISMATCH" });
    const c = confirmAnswer(reg, p.state, at("a.seen"), getAnswer(p.state, at("a.seen")).candidate!.candidateId);
    expect(c.ok && getAnswer(c.state, at("a.seen"))).toMatchObject({ status: "confirmed", candidate: null, confirmed: { value: true } });
  });
  it("prefilled data is only a candidate", () => {
    const p = proposeAnswer(reg, createFormState(reg), at("a.seen"), true, { provenance: { source: "prefill", evidenceRef: "synthetic-1" } });
    expect(p.ok && getAnswer(p.state, at("a.seen"))).toMatchObject({ status: "prefilled", confirmed: null, candidate: { provenance: { source: "prefill" } } });
  });
  it("a correction keeps the old value until the new one is confirmed, then keeps it in history", () => {
    const s = scenario(reg).set("a.seen", true).propose("a.seen", false);
    expect(getAnswer(s.state, at("a.seen"))).toMatchObject({ status: "proposed", confirmed: { value: true } });
    const dropped = rejectCandidate(reg, s.state, at("a.seen"));
    expect(dropped.ok && getAnswer(dropped.state, at("a.seen"))).toMatchObject({ status: "confirmed", confirmed: { value: true } });
    s.confirm("a.seen");
    expect(getAnswer(s.state, at("a.seen"))).toMatchObject({ confirmed: { value: false }, history: [{ value: true }] });
  });
  it("deferral and clarification never discard a confirmed value", () => {
    const s = scenario(reg).set("a.seen", true);
    expect(setAside(reg, s.state, at("a.seen"), "deferred")).toMatchObject({ ok: false, code: "HAS_CONFIRMED_VALUE" });
    const r = requestClarification(reg, s.state, at("a.seen"), "AMBIGUOUS");
    expect(r.ok && getAnswer(r.state, at("a.seen"))).toMatchObject({ status: "needs_clarification", confirmed: { value: true } });
  });
  it("refused operations leave the state untouched", () => {
    const s = scenario(reg).set("a.allergies", ["none"]);
    const before = structuredClone(s.state);
    expect(proposeAnswer(reg, s.state, at("a.reaction"), "hives", prov)).toMatchObject({ ok: false, code: "FIELD_NOT_APPLICABLE" });
    expect(proposeAnswer(reg, s.state, at("visit.urgent"), true, prov)).toMatchObject({ ok: false, code: "WRONG_SCOPE" });
    expect(proposeAnswer(reg, s.state, at("no.field"), true, prov)).toMatchObject({ ok: false, code: "UNKNOWN_FIELD" });
    expect(s.state).toEqual(before);
  });
  it("a volunteered value can be proposed early but not confirmed before its branch is settled", () => {
    const s = scenario(reg).propose("a.reaction", "hives");
    expect(confirmAnswer(reg, s.state, at("a.reaction"), getAnswer(s.state, at("a.reaction")).candidate!.candidateId)).toMatchObject({ ok: false, code: "APPLICABILITY_UNDETERMINED" });
  });
  it("a changed answer recomputes branches; inactive answers are kept separately and come back", () => {
    const s = scenario(reg).set("a.allergies", ["nuts"]).set("a.reaction", "hives").set("a.severity", "mild").propose("a.allergies", ["none"]);
    const r = confirmAnswer(reg, s.state, at("a.allergies"), getAnswer(s.state, at("a.allergies")).candidate!.candidateId);
    if (!r.ok) throw new Error(r.code);
    expect(r.changes).toEqual([
      { address: at("a.reaction"), from: "applicable", to: "not_applicable" },
      { address: at("a.severity"), from: "applicable", to: "not_applicable" },
    ]);
    const review = projectReview(reg, r.state);
    expect(review.sections[0]!.entries.find((e) => e.address.fieldId === "a.reaction")).toMatchObject({ confirmed: null, status: "not_applicable" });
    expect(review.inactive).toEqual(expect.arrayContaining([{ address: at("a.reaction"), value: "hives", reason: "not_applicable" }, { address: at("a.allergies"), value: "nuts", reason: "replaced" }]));
    const back = scenario(reg, r.state).set("a.allergies", ["pollen"]);
    expect(createEvaluator(reg, back.state).field(at("a.severity"))).toBe("applicable");
    expect(getAnswer(back.state, at("a.reaction")).confirmed?.value).toBe("hives");
  });
});

describe("records", () => {
  it("IDs survive removal and are never reused", () => {
    const s = scenario(reg).set("a.seen", true);
    const [a, b] = [s.add("visit"), s.add("visit")];
    s.set("visit.urgent", true, a).set("visit.urgent", false, b);
    const r = removeRecord(reg, s.state, a);
    if (!r.ok) throw new Error(r.code);
    expect(activeRecords(r.state, "visit").map((x) => x.recordId)).toEqual([b]);
    expect(getAnswer(r.state, at("visit.urgent", b)).confirmed?.value).toBe(false);
    expect(proposeAnswer(reg, r.state, at("visit.urgent", a), true, prov)).toMatchObject({ ok: false, code: "UNKNOWN_RECORD" });
    expect(projectReview(reg, r.state).inactive).toContainEqual({ address: at("visit.urgent", a), value: "Yes", reason: "record_removed" });
    const next = addRecord(reg, r.state, { groupId: "visit" });
    expect(next.ok && [a, b].includes(next.recordId)).toBe(false);
  });
  it("accepts more records than the page prints; needs the minimum before closing", () => {
    const s = scenario(reg).set("a.seen", true);
    expect(setCollection(reg, s.state, "visit", "complete")).toMatchObject({ ok: false, code: "TOO_FEW_RECORDS" });
    for (let i = 0; i < 25; i++) s.add("visit");
    expect(activeRecords(s.state, "visit")).toHaveLength(25);
  });
  it("cannot add records to a list that does not apply", () => {
    expect(addRecord(reg, scenario(reg).set("a.seen", false).state, { groupId: "visit" })).toMatchObject({ ok: false, code: "NOT_APPLICABLE" });
  });
});

describe("planning and progress", () => {
  it("asks in form order, confirms pending values, and then asks for more records", () => {
    const s = scenario(reg);
    expect(nextQuestion(reg, s.state)).toMatchObject({ kind: "answer", address: at("a.seen") });
    expect(nextQuestion(reg, s.propose("a.seen", true).state)).toMatchObject({ kind: "confirm", address: at("a.seen") });
    s.confirm("a.seen").set("a.allergies", ["none"]).set("a.nickname", "Max");
    expect(nextQuestion(reg, s.state)).toMatchObject({ kind: "add_record", groupId: "visit" });
    const v = s.add("visit");
    s.set("visit.urgent", false, v).set("visit.cost", 0, v);
    expect(planQuestions(reg, s.state)).toEqual([{ kind: "more_records", section: "main", groupId: "visit", text: "More visits?" }]);
    expect(nextQuestion(reg, s.close("visit").state)).toBeNull();
    expect(calculateProgress(reg, s.state)).toMatchObject({ complete: true, required: 4, confirmed: 4, percentOfKnownRequired: 100 });
  });
  it("identical state gives an identical plan, whatever the insertion order of its keys", () => {
    const s = scenario(reg).set("a.seen", true).set("a.allergies", ["nuts"]);
    const v = s.add("visit");
    s.set("visit.urgent", true, v);
    const shuffled = { ...s.state, answers: Object.fromEntries(Object.entries(s.state.answers).reverse()), records: Object.fromEntries(Object.entries(s.state.records).reverse()) };
    expect(planQuestions(reg, shuffled)).toEqual(planQuestions(reg, s.state));
    expect(calculateProgress(reg, shuffled)).toEqual(calculateProgress(reg, s.state));
  });
  it("a deferred answer is not asked again, counted as missing work, and never complete", () => {
    const r = setAside(reg, createFormState(reg), at("a.seen"), "deferred");
    if (!r.ok) throw new Error(r.code);
    expect(planQuestions(reg, r.state).some((i) => "address" in i && i.address.fieldId === "a.seen")).toBe(false);
    const p = calculateProgress(reg, r.state).sections[0]!;
    expect(p.deferred).toEqual([at("a.seen")]);
    expect(p.complete).toBe(false);
  });
  it("optional fields do not block progress", () => {
    const s = scenario(reg).set("a.seen", false).set("a.allergies", ["none"]);
    expect(calculateProgress(reg, s.state).sections[0]).toMatchObject({ required: 2, confirmed: 2, optionalOpen: 1, inactive: 2, complete: true });
  });
  it("an active section the engine does not collect is reported, not counted as done", () => {
    const s = scenario(reg).set("a.seen", true).set("a.allergies", ["none"]);
    const v = s.add("visit");
    s.set("visit.urgent", true, v).set("visit.cost", 5, v).close("visit");
    const p = calculateProgress(reg, s.state);
    expect(p.percentOfKnownRequired).toBe(100);
    expect(p.complete).toBe(false);
    expect(p.unsupportedSections).toEqual([{ sectionId: "extra", applicability: "applicable", implementation: "defined_only" }]);
  });
});

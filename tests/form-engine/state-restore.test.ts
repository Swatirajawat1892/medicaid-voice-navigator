import { describe, expect, it } from "vitest";
import { restoreFormState } from "@/core/form-engine";
import { ohioMedicaidRegistry as reg } from "@forms/ohio-medicaid/2025-11";
import { syntheticHousehold } from "@forms/ohio-medicaid/2025-11/synthetic-application";
import { everyBranchOpen } from "../application/every-field";

type Loose = Record<string, unknown> & { records: Record<string, Record<string, unknown>>; answers: Record<string, Record<string, unknown>> };
const stored = () => JSON.parse(JSON.stringify(syntheticHousehold().scenario.state)) as Loose;

describe("restoring a stored state", () => {
  it("accepts real states unchanged", () => {
    for (const s of [syntheticHousehold().scenario.state, everyBranchOpen().state]) expect(restoreFormState(reg, JSON.parse(JSON.stringify(s)))).toEqual({ ok: true, state: s });
  });
  it("refuses another form or schema version before looking at anything else", () => {
    expect(restoreFormState(reg, { formId: "ohio_odm_07216", schemaVersion: "2031-01.1" })).toMatchObject({ ok: false, code: "UNSUPPORTED_SCHEMA_VERSION" });
    expect(restoreFormState(reg, { ...stored(), formId: "other" })).toMatchObject({ ok: false, code: "UNSUPPORTED_SCHEMA_VERSION" });
  });
  it.each<[string, (s: Loose) => void]>([
    ["an unknown property", (s) => { s.extra = 1; }],
    ["a missing counter", (s) => { delete s.nextSeq; }],
    ["a counter that would reuse an ID", (s) => { s.nextSeq = 1; }],
    ["an answer to an unknown question", (s) => { s.answers["nope.nope"] = s.answers["applicant.phone"]!; }],
    ["an answer on a record of another group", (s) => { s.answers[`${Object.keys(s.records)[0]}/employment.employer_name`] = s.answers["applicant.phone"]!; }],
    ["a record without its parent", (s) => { Object.values(s.records).find((r) => r.groupId === "employment")!.parentId = "hm_9999"; }],
    ["a value of the wrong kind", (s) => { (s.answers["applicant.phone"]!.confirmed as Record<string, unknown>).value = true; }],
    ["a value for a question that is never stored", (s) => { s.answers["step_6.signature"] = s.answers["applicant.phone"]!; }],
    ["a confirmed answer without a value", (s) => { s.answers["applicant.phone"]!.confirmed = null; }],
  ])("refuses %s, and names the place but no value", (_, damage) => {
    const s = stored();
    damage(s);
    const r = restoreFormState(reg, s);
    expect(r).toMatchObject({ ok: false, code: "INVALID_STATE" });
    expect(JSON.stringify(r)).not.toMatch(/Maria|6145550100/);
  });
  it.each([null, "x", 3, []])("refuses %j", (x) => expect(restoreFormState(reg, x)).toMatchObject({ ok: false, code: "INVALID_STATE" }));
});

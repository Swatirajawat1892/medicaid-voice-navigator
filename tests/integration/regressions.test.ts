import { afterAll, describe, expect, it } from "vitest";
import { findField, findGroup, openApplication, person, testPool } from "./helpers";

/**
 * Required test 20: the seven independently found TASK-003A failures, plus
 * tests 8 and 9, run through stored commands. Every check reads the
 * application back from PostgreSQL with new connections.
 */
const pool = testPool();
afterAll(() => pool.end());
const HOUSEHOLD = "household_member";

describe("domain regressions on stored applications", () => {
  it("1. a household without an active Person 1 cannot be completed", async () => {
    const a = await openApplication(pool);
    await a.add(HOUSEHOLD, { tag: "additional" });
    const finish = () => a.run({ type: "set_collection", groupId: HOUSEHOLD, status: "complete" });
    expect(await finish()).toMatchObject({ ok: false, code: "MISSING_REQUIRED_TAG" });
    await a.add(HOUSEHOLD, { tag: "person_1" });
    expect((await finish()).ok).toBe(true);
    expect(findGroup(await a.reload(), HOUSEHOLD).status).toBe("complete");
  });
  it("2. removing Person 1 reopens a completed household", async () => {
    const a = await openApplication(pool, "example");
    const v = await a.reload();
    expect(findGroup(v, HOUSEHOLD).status).toBe("complete");
    await a.must({ type: "remove_record", recordId: person(v, "Maria") });
    const after = await a.reload();
    expect(findGroup(after, HOUSEHOLD)).toMatchObject({ status: "open", missingTag: "person_1" });
    expect(after.steps.some((s) => s.kind === "add_record" && s.tag === "person_1")).toBe(true);
  });
  it("3 and 8. removing a person flags the confirmed coverage answer that names them and keeps its value", async () => {
    const a = await openApplication(pool, "example");
    const lucia = person(await a.reload(), "Lucia");
    await a.set("coverage.anyone_enrolled", "yes");
    const cov = await a.add("current_coverage");
    await a.set("current_coverage.covered_people", [lucia], cov);
    expect((await a.repository.previewRemoval(a.actor, a.id, lucia))!.references).toHaveLength(1);
    await a.must({ type: "remove_record", recordId: lucia });
    expect(await a.field("current_coverage.covered_people", cov)).toMatchObject({ state: "needs_review", confirmed: null, previous: "Lucia (removed)" });
    expect((await a.stored()).answers[`${cov}/current_coverage.covered_people`]!.confirmed!.value).toEqual([lucia]);
  });
  it("4. a pending coverage reference cannot be confirmed after the person was removed", async () => {
    const a = await openApplication(pool, "example");
    const lucia = person(await a.reload(), "Lucia");
    await a.set("coverage.anyone_enrolled", "yes");
    const cov = await a.add("current_coverage");
    const candidate = await a.propose("current_coverage.covered_people", [lucia], cov);
    await a.must({ type: "remove_record", recordId: lucia });
    expect(await a.confirm("current_coverage.covered_people", candidate, cov)).toMatchObject({ ok: false, code: "UNKNOWN_RECORD" });
    expect((await a.field("current_coverage.covered_people", cov)).confirmed).toBeNull();
  });
  it("5. a pending other-income type does not cover the chosen type", async () => {
    const a = await openApplication(pool, "example");
    await a.set("income.other_types", ["pensions"]);
    const rec = await a.add("other_income", { parentId: person(await a.reload(), "Daniel") });
    const candidate = await a.propose("other_income.type", "pensions", rec);
    const finish = () => a.run({ type: "set_collection", groupId: "other_income", status: "complete" });
    expect(await finish()).toMatchObject({ ok: false, code: "UNCOVERED_OPTIONS" });
    await a.confirm("other_income.type", candidate, rec);
    expect((await finish()).ok).toBe(true);
  });
  it("6. an authorized representative is asked about the applicant", async () => {
    const a = await openApplication(pool, "example");
    const maria = person(await a.reload(), "Maria");
    expect((await a.field("person.is_pregnant", maria)).question).toBe("Are you pregnant?");
    await a.set("parties.respondent_role", "authorized_representative");
    expect((await a.field("person.is_pregnant", maria)).question).toBe("Is Maria pregnant?");
  });
  it("7 and 9. a confirmed dependent answer needs review when its branch applies again", async () => {
    const a = await openApplication(pool, "example");
    const maria = person(await a.reload(), "Maria");
    await a.set("person.is_pregnant", "no", maria);
    await a.set("person.wants_health_coverage", "no", maria);
    expect((await a.field("person.is_pregnant", maria)).state).toBe("not_applicable");
    await a.set("person.wants_health_coverage", "yes", maria);
    const f = findField(await a.reload(), "person.is_pregnant", maria);
    expect(f).toMatchObject({ state: "needs_review", confirmed: null, previous: "No", reviewReasons: ["BRANCH_REACTIVATED"] });
    await a.must({ type: "reaffirm", address: f.address });
    expect(await a.field("person.is_pregnant", maria)).toMatchObject({ state: "confirmed", confirmed: "No" });
  });
});

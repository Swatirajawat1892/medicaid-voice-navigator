import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { applyCommand, type ApplicationCommand } from "@/core/application/commands";
import { createInMemoryStore } from "@/core/application/store";
import { projectApplication } from "@/core/application/view";
import { createFormState, normalizeValue } from "@/core/form-engine";
import { renderers } from "@/components/form-engine/field-renderers";
import { ohioMedicaidForm, ohioMedicaidRegistry as reg } from "@forms/ohio-medicaid/2025-11";
import { syntheticHousehold, SYNTHETIC_AS_OF } from "@forms/ohio-medicaid/2025-11/synthetic-application";
import { everyBranchOpen } from "./every-field";

const implemented = ohioMedicaidForm.fields.filter((f) => f.implementation === "implemented");
const ctx = { asOf: SYNTHETIC_AS_OF, provenance: { source: "typed" as const } };

describe("application store", () => {
  it("refuses a command made against an older revision and returns the current view", async () => {
    const store = createInMemoryStore(reg, { asOf: SYNTHETIC_AS_OF });
    const address = { fieldId: "parties.respondent_role", recordId: null };
    const first = await store.execute({ type: "propose", address, raw: "helper" }, 0);
    expect(first).toMatchObject({ ok: true, view: { revision: 1 } });
    const stale = await store.execute({ type: "propose", address, raw: "contact_person" }, 0);
    expect(stale).toMatchObject({ ok: false, code: "STALE_REVISION", view: { revision: 1 } });
    expect((await store.load()).sections[0]!.fields[0]).toMatchObject({ state: "pending", pending: { display: "Someone helping" }, confirmed: null });
  });
  it("views and commands are plain JSON, so they can cross a network boundary", () => {
    const view = projectApplication(reg, syntheticHousehold().scenario.state);
    expect(JSON.parse(JSON.stringify(view))).toEqual(view);
  });
  it("a command cannot set its own provenance or date, or store a manual-only value", () => {
    const state = createFormState(reg);
    const forged = { type: "propose", address: { fieldId: "parties.respondent_role", recordId: null }, raw: "helper", provenance: { source: "external_party" }, asOf: "1900-01-01" } as unknown as ApplicationCommand;
    const r = applyCommand(reg, state, forged, ctx);
    expect(r.ok && r.state.answers["parties.respondent_role"]!.candidate!.provenance).toEqual({ source: "typed" });
    for (const fieldId of ["application.voter_registration_choice", "step_6.signature"]) expect(applyCommand(reg, state, { type: "propose", address: { fieldId, recordId: null }, raw: "x" }, ctx), fieldId).toMatchObject({ ok: false, code: "MANUAL_ONLY" });
  });
});

describe("field renderers", () => {
  it("every implemented field has a renderer; sensitive and signature types have none", () => {
    expect(implemented).toHaveLength(104);
    for (const f of implemented) expect(renderers[f.dataType], f.id).not.toBeNull();
    expect([renderers.sensitive_id, renderers.signature, renderers.informational]).toEqual([null, null, null]);
  });
  it("starting a correction from a stored value gives back the same value", () => {
    const samples: Record<string, unknown> = {
      text: "Daughter", person_name: "Mary-Jane O'Neil", date: "2016-11-20", boolean: false, integer: 2, money: { amount: "1234.50", basis: "gross" }, phone: "614-555-0100", email: "a@example.org",
      address: { line1: "1 A St", unit: "2", city: "Dayton", state: "OH", zip: "45402" },
    };
    for (const f of implemented) {
      const raw = f.options ? (f.dataType === "multi_select" ? [f.options[0]!.value, f.options.at(-1)!.value] : f.options[0]!.value) : f.dataType === "record_refs" ? ["hm_0001"] : f.validation.format === "us_state" ? "Ohio" : samples[f.dataType];
      const stored = normalizeValue(f, raw);
      if (!stored.ok) throw new Error(`${f.id}: ${stored.code}`);
      const r = renderers[f.dataType]!;
      const spec = { dataType: f.dataType, choices: [], grossOnly: f.validation.moneyBasis === "gross", partialDate: false, exclusive: [], maxLength: null };
      expect(normalizeValue(f, r.toRaw(r.fromValue(stored.value), spec)), f.id).toEqual(stored);
    }
    for (const d of ["2006", "2006-06"]) expect(normalizeValue(reg.field("person.foster_care_entered")!, renderers.date!.fromValue(d))).toEqual({ ok: true, value: d });
  });
  it("the every-branch fixture really reaches all 104 implemented questions", () => {
    const view = projectApplication(reg, everyBranchOpen().state);
    const live = view.sections.flatMap((s) => [...s.fields, ...s.groups.flatMap((g) => g.records.flatMap((r) => r.fields))]).filter((f) => !["not_applicable", "undetermined"].includes(f.state));
    const reached = new Set(live.map((f) => f.address.fieldId));
    expect(implemented.map((f) => f.id).filter((id) => !reached.has(id))).toEqual([]);
  });
});

describe("boundaries", () => {
  const files = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((x) => (x.isDirectory() ? files(path.join(d, x.name)) : /\.tsx?$/.test(x.name) ? [path.join(d, x.name)] : []));
  const ui = files("src/components/application");
  it("components hold no form rules: no field, option or section IDs and no engine evaluation", () => {
    const ids = [...ohioMedicaidForm.fields.map((f) => f.id), ...ohioMedicaidForm.groups.map((g) => g.id), ...ohioMedicaidForm.sections.map((s) => s.id)].filter((x) => /[._]/.test(x));
    for (const f of ui) {
      const text = readFileSync(f, "utf8");
      for (const id of ids) expect(text.includes(`"${id}"`), `${f} mentions ${id}`).toBe(false);
      for (const m of text.matchAll(/import (type )?(\{[^}]*\}) from "@\/core\/form-engine"/g)) expect(m[1], `${f} must import only types from the engine: ${m[2]}`).toBe("type ");
    }
  });
  it("the application uses no browser storage, reads no cookies, and only its store talks to its own API", () => {
    for (const f of [...ui, ...files("src/core/application"), ...files("src/app/application")]) {
      const text = readFileSync(f, "utf8");
      expect(text, f).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.cookie|WebSocket|openai|https?:\/\//i);
      expect(/\bfetch\(/.test(text), f).toBe(f.endsWith("server-store.ts"));
    }
  });
  it("browser code never imports server code, the database configuration or a whole form definition", () => {
    for (const f of [...ui, ...files("src/app/application")]) expect(readFileSync(f, "utf8"), f).not.toMatch(/@\/server|config\/(database|env)|@forms\/|from "pg"|process\.env/);
  });
});

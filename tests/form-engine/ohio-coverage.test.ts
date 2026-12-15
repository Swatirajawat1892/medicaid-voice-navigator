import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ohioMedicaidForm, ohioMedicaidRegistry } from "@forms/ohio-medicaid/2025-11";
import { coverageManifest, expandWidgets } from "@forms/ohio-medicaid/2025-11/coverage";
import manifest from "@forms/ohio-medicaid/2025-11/manifest.json";
import { getFieldDefinition, listFieldIds } from "@/core/form-engine/field-catalog";

const DIR = "forms/ohio-medicaid/2025-11";
const sha = (f: string) => createHash("sha256").update(readFileSync(`${DIR}/${f}`)).digest("hex");
const inventory = JSON.parse(readFileSync(`${DIR}/ODM07216-widget-inventory.json`, "utf8")) as { widgets: { widget_id: string; page: number }[] };

describe("Ohio Medicaid coverage manifest", () => {
  it("the official source files are unmodified", () => {
    expect(sha("ODM07216fillx.pdf")).toBe(manifest.source.sha256);
    expect(sha("ODM07216-widget-inventory.json")).toBe(manifest.source.widgetInventorySha256);
  });

  it("accounts for every one of the 967 widgets exactly once, on a page the entry cites", () => {
    const seen = new Map<string, string>();
    for (const e of coverageManifest.entries) {
      for (const id of (e.widgets ?? []).flatMap(expandWidgets)) {
        expect(seen.get(id), `${id} is claimed twice`).toBeUndefined();
        expect(e.pages).toContain(Number(id.slice(1, 3)));
        seen.set(id, e.id);
      }
    }
    expect(seen.size).toBe(967);
    expect([...seen.keys()].sort()).toEqual(inventory.widgets.map((w) => w.widget_id).sort());
  });

  it("covers all 29 pages", () => {
    const pages = new Set(coverageManifest.entries.flatMap((e) => e.pages));
    expect(Array.from({ length: 29 }, (_, i) => i + 1).filter((p) => !pages.has(p))).toEqual([]);
  });

  it("every official field is listed, and no entry claims more than its fields do", () => {
    const listed = new Set(coverageManifest.entries.flatMap((e) => e.fieldIds ?? []));
    expect(ohioMedicaidForm.fields.filter((f) => f.origin !== "engine" && !listed.has(f.id)).map((f) => f.id)).toEqual([]);
    for (const e of coverageManifest.entries) {
      for (const id of e.fieldIds ?? []) {
        const f = ohioMedicaidRegistry.field(id);
        expect(f, `${e.id} lists unknown field ${id}`).toBeDefined();
        // Appendix B and E reuse the person's name; those entries stay defined_only.
        if (f!.section === e.section) expect(f!.implementation, `${e.id} / ${id}`).toBe(e.status);
        else expect(e.status).not.toBe("implemented");
      }
      if (e.status === "implemented") expect(e.fieldIds?.length, e.id).toBeGreaterThan(0);
    }
  });

  it("sensitive identifiers and signatures are never conversational", () => {
    const sensitive = ohioMedicaidForm.fields.filter((f) => ["sensitive_id", "signature"].includes(f.dataType));
    expect(sensitive.map((f) => f.id)).toEqual(expect.arrayContaining(["person.ssn", "person.immigration_document_id", "abd_person.medicare_number", "resource.account_number", "current_coverage.policy_number", "step_6.signature"]));
    for (const f of sensitive) expect(f.collectionMode, f.id).not.toBe("conversational");
  });
});

describe("existing voice catalog stays compatible", () => {
  it("the voice runtime's fields match the new definitions", () => {
    const renamed: Record<string, string> = { "income.gross_pay_amount": "employment.gross_pay", "income.pay_frequency": "employment.pay_frequency" };
    for (const id of listFieldIds()) {
      const old = getFieldDefinition(id)!;
      const now = ohioMedicaidRegistry.field(renamed[id] ?? id)!;
      expect(now, id).toBeDefined();
      expect(now.dataType === "person_name" ? "text" : now.dataType).toBe(old.valueType);
      expect(now.sources.map((s) => s.page)).toContain(old.formPage);
      if (old.options) expect(now.options!.map((o) => o.value)).toEqual([...old.options]);
    }
  });
});

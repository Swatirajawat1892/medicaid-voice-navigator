import { execFileSync, spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { ohioMedicaidForm } from "@forms/ohio-medicaid/2025-11";

/** Compares the recorded official wording with the PDF's text layer. Needs poppler's pdftotext; skipped (and reported as skipped) without it. */
const PDF = "forms/ohio-medicaid/2025-11/ODM07216fillx.pdf";
const hasPdftotext = spawnSync("pdftotext", ["-v"]).error === undefined;

const clean = (s: string) => s.normalize("NFKC").replace(/[’‘]/g, "'").replace(/[“”]/g, '"').replace(/[☐_]/g, "").replace(/[–-]/g, "").replace(/\s+/g, "").toLowerCase();

describe.skipIf(!hasPdftotext)("official wording matches the PDF", () => {
  const pages = (mode: string[]) => execFileSync("pdftotext", [...mode, "-enc", "UTF-8", PDF, "-"], { encoding: "utf8", maxBuffer: 1 << 24 }).split("\f").map(clean);
  // Table headers wrap across columns, so a label must appear whole in one of the reading orders.
  const readings = hasPdftotext ? [pages([]), pages(["-raw"]), pages(["-layout"])] : [];
  const printedOn = (page: number, text: string) => readings.some((r) => r[page - 1]!.includes(clean(text)));

  it("every field, group and option label is printed on the page it cites", () => {
    const missing: string[] = [];
    for (const f of ohioMedicaidForm.fields) {
      for (const s of f.sources) if (!printedOn(s.page, s.label)) missing.push(`${f.id} p${s.page}: ${s.label}`);
      for (const o of f.options ?? []) if (o.printedOnForm && !f.sources.some((s) => printedOn(s.page, o.label))) missing.push(`${f.id} option: ${o.label}`);
    }
    for (const g of ohioMedicaidForm.groups) for (const s of g.sources) if (!printedOn(s.page, s.label)) missing.push(`group ${g.id} p${s.page}: ${s.label}`);
    expect(missing).toEqual([]);
    // The check can fail: wording that is not on the page is reported.
    expect(printedOn(6, "Do you plan to file a state income tax return?")).toBe(false);
  });
});

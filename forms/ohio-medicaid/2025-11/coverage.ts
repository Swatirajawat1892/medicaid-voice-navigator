import { z } from "zod";
import { IMPLEMENTATION_STATUSES } from "../../../src/core/form-engine/schema";
import raw from "./coverage-manifest.json";

const WidgetRange = z.string().regex(/^p\d{2}-w\d{3}(\.\.w\d{3})?$/);

export const CoverageManifestSchema = z
  .object({
    formId: z.string(),
    schemaVersion: z.string(),
    revision: z.string(),
    widgetRangeFormat: z.string(),
    statuses: z.record(z.enum(IMPLEMENTATION_STATUSES), z.string()),
    pdfIssues: z.array(z.object({ widgets: z.array(WidgetRange), issue: z.string() }).strict()),
    entries: z.array(
      z
        .object({
          id: z.string(),
          section: z.string(),
          pages: z.array(z.number().int()).min(1),
          question: z.string(),
          title: z.string(),
          status: z.enum(IMPLEMENTATION_STATUSES),
          fieldIds: z.array(z.string()).optional(),
          widgets: z.array(WidgetRange).optional(),
          needsReview: z.boolean().optional(),
          notes: z.array(z.string()).optional(),
        })
        .strict(),
    ),
  })
  .strict();

export const coverageManifest = CoverageManifestSchema.parse(raw);

/** "p05-w001..w004" -> the four widget IDs. */
export function expandWidgets(range: string): string[] {
  const m = /^(p\d{2})-w(\d{3})(?:\.\.w(\d{3}))?$/.exec(range)!;
  const from = Number(m[2]);
  const to = Number(m[3] ?? m[2]);
  return Array.from({ length: to - from + 1 }, (_, i) => `${m[1]}-w${String(from + i).padStart(3, "0")}`);
}

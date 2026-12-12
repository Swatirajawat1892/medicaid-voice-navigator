import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { getFieldDefinition } from "../../core/form-engine/field-catalog";

/**
 * SAMPLE TOOL (TASK-001): read-only, deterministic, synthetic. Proves the
 * typed Zod-in/Zod-out tool path through Mastra. It does not go through the
 * execution harness yet (TASK-003) and is not one of the production tools
 * listed in docs/HARNESS_ENGINEERING.md.
 */
export const FieldIdSchema = z
  .string()
  .min(3)
  .max(64)
  .regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/, "must be a dotted logical field ID");

const FieldDefinitionSchema = z.object({
  fieldId: z.string(),
  label: z.string(),
  formStep: z.string(),
  formPage: z.number().int(),
  scope: z.enum(["application", "person"]),
  valueType: z.enum(["text", "enum", "money", "boolean", "date"]),
  options: z.array(z.string()).optional(),
  guidance: z.string(),
});

export const SampleFieldDefinitionOutputSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), field: FieldDefinitionSchema }),
  // Stable error code; never echo arbitrary input back as instructions.
  z.object({ ok: z.literal(false), code: z.literal("UNKNOWN_FIELD") }),
]);

export const sampleFieldDefinitionTool = createTool({
  id: "sample_get_field_definition",
  description:
    "SAMPLE (synthetic, read-only): look up the definition and collection guidance for one logical form field by its ID.",
  inputSchema: z.object({ fieldId: FieldIdSchema }),
  outputSchema: SampleFieldDefinitionOutputSchema,
  execute: async ({ fieldId }) => {
    const field = getFieldDefinition(fieldId);
    if (!field) return { ok: false as const, code: "UNKNOWN_FIELD" as const };
    return {
      ok: true as const,
      field: { ...field, options: field.options ? [...field.options] : undefined },
    };
  },
});

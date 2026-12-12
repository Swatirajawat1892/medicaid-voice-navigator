import type { z } from "zod";

/**
 * Mastra validates tool input before `execute` and, on failure, returns a
 * ValidationError that echoes the raw provided arguments to the caller/model.
 * To keep a single validator with sanitized errors, the Mastra-facing schema
 * advertises the strict Zod JSON Schema (so the model sees exact types) but
 * passes values through; the shared executor then validates with the same
 * strict Zod schema and returns stable error codes.
 * Uses the Standard Schema / Standard JSON Schema interfaces that
 * @mastra/core 1.89.0 accepts (PublicSchema includes StandardSchemaWithJSON).
 */
type JsonSchemaFns = {
  input: (options: { target: string }) => Record<string, unknown>;
  output: (options: { target: string }) => Record<string, unknown>;
};

export function passthroughSchema(strict: z.ZodType) {
  const standard = (strict as unknown as { "~standard": { jsonSchema?: JsonSchemaFns } })["~standard"];
  if (!standard?.jsonSchema) throw new Error("zod schema does not expose ~standard.jsonSchema");
  return {
    "~standard": {
      version: 1 as const,
      vendor: "medicaid-harness",
      validate: (value: unknown) => ({ value: value as Record<string, unknown> }),
      jsonSchema: standard.jsonSchema,
    },
  };
}

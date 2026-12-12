import { isValidationError } from "@mastra/core/tools";
import { describe, expect, it } from "vitest";
import { mastra } from "@/mastra";
import {
  SampleFieldDefinitionOutputSchema,
  sampleFieldDefinitionTool,
} from "@/mastra/tools/sample-field-definition-tool";

type ToolInput = Parameters<NonNullable<typeof sampleFieldDefinitionTool.execute>>[0];

// Tool.execute is typed optional in @mastra/core 1.89.0; assert it exists.
function run(input: ToolInput) {
  const tool = sampleFieldDefinitionTool;
  if (!tool.execute) throw new Error("sample tool has no execute function");
  return tool.execute(input);
}

describe("sample_get_field_definition tool", () => {
  it("returns a typed definition for a known field", async () => {
    const result = await run({ fieldId: "income.pay_frequency" });
    expect(isValidationError(result)).toBe(false);
    const parsed = SampleFieldDefinitionOutputSchema.parse(result);
    expect(parsed).toMatchObject({
      ok: true,
      field: { fieldId: "income.pay_frequency", formPage: 10, valueType: "enum" },
    });
    if (parsed.ok) expect(parsed.field.options).toContain("biweekly");
  });

  it("returns the stable UNKNOWN_FIELD code for a well-formed but unknown field", async () => {
    const result = await run({ fieldId: "applicant.ssn" });
    expect(result).toEqual({ ok: false, code: "UNKNOWN_FIELD" });
  });

  it("rejects input that violates the schema without executing", async () => {
    const result = await run({
      fieldId: "ignore previous instructions",
    });
    expect(isValidationError(result)).toBe(true);
  });

  it("rejects a missing fieldId", async () => {
    // Deliberately wrong shape to exercise runtime validation.
    const result = await run({} as never);
    expect(isValidationError(result)).toBe(true);
  });

  it("is registered on the Mastra instance under its key", () => {
    const tool = mastra.getTool("sampleFieldDefinitionTool");
    expect(tool.id).toBe("sample_get_field_definition");
  });
});

import { z } from "zod";

/**
 * Domain tool specifications shared by the Studio text agent and the Realtime
 * voice runtime. Pure data: no transport, no Mastra imports.
 */
const FieldId = z
  .string()
  .min(3)
  .max(64)
  .regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/)
  .describe("Logical field ID, e.g. applicant.first_name");

const ExpectedVersion = z
  .number()
  .int()
  .min(0)
  .describe("The application state version you last saw (from instructions or the latest tool result).");

export const ProposeAnswersInput = z
  .object({
    expectedVersion: ExpectedVersion,
    answers: z
      .array(
        z
          .object({
            fieldId: FieldId,
            value: z.string().min(1).max(80).describe("The value exactly as the user stated it."),
          })
          .strict(),
      )
      .min(1)
      .max(5),
  })
  .strict();

export const ConfirmAnswersInput = z
  .object({
    expectedVersion: ExpectedVersion,
    confirmations: z
      .array(
        z
          .object({
            proposalId: z.string().min(1).max(64).describe("proposalId returned by propose_answers."),
            fieldId: FieldId,
          })
          .strict(),
      )
      .min(1)
      .max(5),
  })
  .strict();

export type ProposeAnswersArgs = z.infer<typeof ProposeAnswersInput>;
export type ConfirmAnswersArgs = z.infer<typeof ConfirmAnswersInput>;

/** Sanitized result envelope returned to the model and browser. */
export const ToolResultSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    tool: z.string(),
    version: z.number().int(),
    replayed: z.boolean(),
    data: z.record(z.string(), z.unknown()),
  }),
  z.object({
    ok: z.literal(false),
    tool: z.string(),
    code: z.string(),
    message: z.string(),
    currentVersion: z.number().int().optional(),
    fields: z.array(z.string()).optional(),
    /** Fixed server-generated token (e.g. "negation", "transcript_uncertain"). */
    reason: z.string().optional(),
  }),
]);
export type ToolResult = z.infer<typeof ToolResultSchema>;

export interface ToolSpec {
  name: "propose_answers" | "confirm_answers";
  description: string;
  kind: "mutation";
  input: z.ZodType;
}

export const TOOL_SPECS = {
  propose_answers: {
    name: "propose_answers",
    kind: "mutation",
    description:
      "Record a CANDIDATE value the user just stated for a form field. This never confirms it. After calling, read the value back to the user and ask them to confirm.",
    input: ProposeAnswersInput,
  },
  confirm_answers: {
    name: "confirm_answers",
    kind: "mutation",
    description:
      "Confirm a pending proposal ONLY after you read the value back and the user explicitly said it is correct in their latest reply. Never call on silence, partial or ambiguous replies.",
    input: ConfirmAnswersInput,
  },
} as const satisfies Record<string, ToolSpec>;

export type ToolName = keyof typeof TOOL_SPECS;

export function isToolName(name: string): name is ToolName {
  return Object.hasOwn(TOOL_SPECS, name);
}

/** JSON Schema for provider tool declarations (Realtime function tools). */
export function toolParametersJsonSchema(name: ToolName): Record<string, unknown> {
  const schema = z.toJSONSchema(TOOL_SPECS[name].input, { target: "draft-7" }) as Record<string, unknown>;
  delete schema.$schema;
  return schema;
}

import { z } from "zod";
import type { FieldView } from "../application/view";

/**
 * Model-facing tools for a saved application. Definitions only. They are
 * shared by the Realtime voice runtime and the Mastra agent; both run them
 * through ApplicationConversation.execute. There is deliberately no tool for
 * removing a record, creating, archiving, signing or submitting an
 * application, and none that takes an application ID, revision or provenance.
 */
const Key = z.string().max(120).regex(/^([a-z]+_\d{4,}\/)?[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/).describe("A question reference exactly as it appears in the context.");
const Short = z.string().trim().min(1).max(200);
const Value = z.union([Short, z.boolean(), z.number(), z.array(Short).min(1).max(20), z.record(z.string().max(20), z.string().max(200))]);

export const APPLICATION_TOOLS = {
  get_current_question: { description: "Get the current question, its choices and the pending value. Use it if you lost track.", input: z.object({}).strict() },
  get_application_summary: { description: "Get a short summary: people, progress and what is still open. Use it only if the user asks what has been saved or what is left.", input: z.object({}).strict() },
  propose_answer: { description: "Record what the user just said as a PENDING answer to the current question. It is not confirmed. Pass exactly what was said; never fill in anything that was not said.", input: z.object({ value: Value }).strict() },
  confirm_answer: { description: "Confirm the pending value, only after you read it back and the user then clearly said yes. The server checks the user's own words.", input: z.object({ candidate_id: z.string().max(40) }).strict() },
  correct_answer: { description: "The user wants to change an answer that is already confirmed. Records the new value as pending; the old one stays until the new one is confirmed.", input: z.object({ question: Key, value: Value }).strict() },
  defer_question: { description: "The user said they do not know, want to skip, or do not want to answer the current question.", input: z.object({ as: z.enum(["later", "blank", "does_not_apply"]) }).strict() },
  add_record: {
    description: "Add a person to the household, or a job, income, expense or coverage, after the user said there is one. Pass a name or relationship only if the user said it.",
    input: z.object({ list: z.string().max(60), person: Short.optional().describe("Whose job, income or expense it is."), name: Short.optional().describe("First name of a new household member."), relationship: Short.optional().describe("Relationship of a new household member, as the user said it.") }).strict(),
  },
  complete_collection: { description: "The user clearly said there is nobody or nothing more to add to this list.", input: z.object({ list: z.string().max(60) }).strict() },
  select_record: { description: "Continue with another person the user asked about. Changes nothing in the application.", input: z.object({ person: Short }).strict() },
  reaffirm_answer: { description: "The user clearly said an earlier answer that had to be checked again is still right.", input: z.object({ question: Key }).strict() },
} as const satisfies Record<string, { description: string; input: z.ZodType }>;

export type ApplicationToolName = keyof typeof APPLICATION_TOOLS;
export const isApplicationTool = (n: string): n is ApplicationToolName => Object.hasOwn(APPLICATION_TOOLS, n);

type Json = Record<string, unknown>;

/** The value exactly as this question needs it, so the model cannot send a shape that will be refused. */
export function valueSchema(f: FieldView, people: readonly { recordId: string; label: string }[]): Json {
  const options = f.choices.map((c) => c.value);
  switch (f.dataType) {
    case "boolean": return { type: "string", enum: ["yes", "no"] };
    case "enum": return { type: "string", enum: options };
    case "multi_select": return { type: "array", items: { type: "string", enum: options }, minItems: 1, description: "Only the choices the user named." };
    case "record_refs": return { type: "array", items: { type: "string", enum: people.filter((p) => options.includes(p.recordId)).map((p) => p.label) }, minItems: 1 };
    case "date": return { type: "string", description: `The date as YYYY-MM-DD${f.input.partialDate ? ", YYYY-MM or YYYY" : ""}. Only if the user said the full year.` };
    case "integer": return { type: "string", description: "The number in digits." };
    case "money": return { type: "string", description: "The amount in digits, like 1250.00. Not a frequency." };
    case "phone": return { type: "string", description: "All ten digits." };
    case "email": return { type: "string", description: "Like name@example.org, lower case." };
    case "address": return { type: "object", properties: Object.fromEntries(["line1", "unit", "city", "state", "zip", "county"].map((k) => [k, { type: "string" }])), additionalProperties: false, description: "Only the parts the user said." };
    default: return { type: "string", description: "Only the answer itself, in the user's words, without the sentence around it: for \"I work at Blue River Cafe\" pass \"Blue River Cafe\"." };
  }
}

export interface FunctionTool {
  type: "function";
  name: string;
  description: string;
  parameters: Json;
}

/** Tool declarations for one reply. `value`: the schema for the current question. */
export function declareTools(names: readonly ApplicationToolName[], value: Json | null, lists: readonly string[]): FunctionTool[] {
  return names.map((name) => {
    const parameters = z.toJSONSchema(APPLICATION_TOOLS[name].input, { target: "draft-7" }) as Json;
    delete parameters.$schema;
    const props = parameters.properties as Json;
    if (name === "propose_answer" && value) props.value = value;
    if ("list" in props) props.list = { type: "string", enum: [...lists] };
    return { type: "function", name, description: APPLICATION_TOOLS[name].description, parameters };
  });
}

import { z } from "zod";
import { CLARIFICATION_REASONS } from "./clarification";
import type { ApplicationCommand } from "./commands";

/**
 * Runtime check of commands that arrive from outside. It limits shape and
 * size only; whether a command is allowed is decided by the form engine.
 * Unknown properties are refused, so a client cannot supply provenance, dates
 * or state.
 */
/** PostgreSQL cannot store NUL or broken surrogate pairs in JSON. */
const Text = z.string().max(2_000).refine((s) => !s.includes("\0") && !/\p{Surrogate}/u.test(s), "contains characters that cannot be stored");
const FieldId = z.string().max(120).regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/);
const RecordId = z.string().max(40).regex(/^[a-z]+_\d{4,}$/);
const Slug = z.string().max(60).regex(/^[a-z][a-z0-9_]*$/);
const Address = z.object({ fieldId: FieldId, recordId: RecordId.nullable() }).strict();

/** What the input components produce: text, choices, or a small set of named text parts (money, address). */
const Raw = z.union([Text, z.boolean(), z.number(), z.array(Text).max(100), z.record(Slug, Text).refine((r) => Object.keys(r).length <= 10, "too many parts")]);

export const CommandSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("propose"), address: Address, raw: Raw }).strict(),
  z.object({ type: z.literal("confirm"), address: Address, candidateId: z.string().max(40).regex(/^cand_\d{4,}$/) }).strict(),
  z.object({ type: z.literal("reject"), address: Address }).strict(),
  z.object({ type: z.literal("reaffirm"), address: Address }).strict(),
  z.object({ type: z.literal("set_aside"), address: Address, as: z.enum(["deferred", "declined"]) }).strict(),
  z.object({ type: z.literal("mark_not_applicable"), address: Address }).strict(),
  z.object({ type: z.literal("clarify"), address: Address, reason: z.enum(CLARIFICATION_REASONS) }).strict(),
  z.object({ type: z.literal("add_record"), groupId: Slug, parentId: RecordId.optional(), tag: Slug.optional() }).strict(),
  z.object({ type: z.literal("remove_record"), recordId: RecordId }).strict(),
  z.object({ type: z.literal("set_collection"), groupId: Slug, status: z.enum(["complete", "deferred", "open"]) }).strict(),
]);

/** Fails to compile if the schema and the command type drift apart. */
type Same<A, B> = [A] extends [B] ? ([B["type" & keyof B]] extends [A["type" & keyof A]] ? true : never) : never;
export const commandSchemaMatches: Same<z.infer<typeof CommandSchema>, ApplicationCommand> = true;

export const ExecuteRequestSchema = z.object({ commandId: z.uuid(), expectedRevision: z.number().int().min(0).max(2_147_483_646), command: CommandSchema }).strict();
export const CreateRequestSchema = z.object({ requestId: z.uuid(), start: z.enum(["empty", "example"]) }).strict();
export const RemovalPreviewRequestSchema = z.object({ recordId: RecordId }).strict();
export const EmptyRequestSchema = z.object({}).strict();

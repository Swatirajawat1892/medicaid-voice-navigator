import { z } from "zod";
import { RuleSchema } from "./rule-types";

/** Zod schemas for form definitions. Generic: nothing here is specific to one form. */

export const DATA_TYPES = [
  "text", "person_name", "date", "boolean", "integer", "decimal", "money", "enum", "multi_select",
  "phone", "email", "address", "record_refs", "informational", "sensitive_id", "signature",
] as const;

/** Honest status of a field or question group in this release. */
export const IMPLEMENTATION_STATUSES = [
  "implemented", "defined_only", "manual_only", "external_party", "informational", "requires_review", "deferred",
] as const;

/** Who supplies the answer, and how. */
export const COLLECTION_MODES = ["conversational", "manual_only", "external_party", "human_signature", "informational"] as const;

/**
 * explicit: the person confirms the value. explicit_spelled: confirm including
 * spelling. human_only: completed by a person outside the engine. none: nothing to confirm.
 */
export const CONFIRMATION_POLICIES = ["explicit", "explicit_spelled", "human_only", "none"] as const;

const FieldId = z.string().regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/, "must be a dotted logical field ID");
const SlugId = z.string().regex(/^[a-z][a-z0-9_]*$/);

export const SourceRefSchema = z
  .object({
    /** Physical variant of the same logical question, e.g. person_1 / person_2 / appendix_d. */
    variant: SlugId.optional(),
    page: z.number().int().min(1),
    question: z.string().min(1),
    /** Wording printed on the official form for this variant. */
    label: z.string().min(1),
  })
  .strict();

export const OptionSchema = z
  .object({
    value: SlugId,
    label: z.string().min(1),
    /** False when the engine offers an option the form does not print. */
    printedOnForm: z.boolean(),
    /** Cannot be combined with other options (e.g. "None"). */
    exclusive: z.boolean().optional(),
  })
  .strict();

export const ValidationSchema = z
  .object({
    maxLength: z.number().int().positive().optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    /** Dates compare with the caller-supplied asOf date, never a clock. */
    notFuture: z.boolean().optional(),
    notPast: z.boolean().optional(),
    /** "full" needs a day; "partial" also accepts YYYY-MM and YYYY. */
    datePrecision: z.enum(["full", "partial"]).optional(),
    format: z.enum(["us_state"]).optional(),
    /** Money must be stated on this basis; otherwise it needs clarification. */
    moneyBasis: z.enum(["gross"]).optional(),
    /** record_refs: the group whose records may be referenced. */
    refGroup: SlugId.optional(),
    /** record_refs: only records for which this is not false may be referenced (printed scope of the question). */
    refWhere: RuleSchema.optional(),
  })
  .strict();

export const FieldDefinitionSchema = z
  .object({
    id: FieldId,
    formId: z.string().min(1),
    schemaVersion: z.string().min(1),
    section: SlugId,
    scope: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("application") }).strict(),
      z.object({ kind: z.literal("group"), groupId: SlugId }).strict(),
    ]),
    dataType: z.enum(DATA_TYPES),
    /**
     * official: printed question. instruction_gate: makes a printed instruction
     * ("if different from home address") answerable. engine: needed by the
     * engine and not part of the form.
     */
    origin: z.enum(["official", "instruction_gate", "engine"]),
    sources: z.array(SourceRefSchema),
    /**
     * Simplified wording. `default` works whoever is answering: {name} is the
     * person the answer is about, {primary} the primary person ("you" when that
     * person is answering). `self` is used only when the confirmed parties say
     * the person answering is the person the answer is about.
     */
    question: z.object({ default: z.string().min(1), self: z.string().min(1).optional() }).strict(),
    help: z.string().optional(),
    options: z.array(OptionSchema).min(1).optional(),
    validation: ValidationSchema,
    applicability: RuleSchema,
    /** optionalWhen: required unless the rule is true. */
    requirement: z.union([z.enum(["required", "optional"]), z.object({ optionalWhen: RuleSchema }).strict()]),
    /** The question's own printed precondition that the form never asks separately; lets a person say "does not apply to me". */
    statedPrecondition: z.string().optional(),
    /** The answer is relative to the primary person ("related to Person 1"), so it must be reviewed when that person is replaced. */
    relativeToPrimary: z.boolean().optional(),
    /** Unresolved questions about the official form. Shown until decided, never resolved by the engine. */
    openIssues: z.array(z.object({ id: SlugId, variant: SlugId.optional(), text: z.string().min(1) }).strict()).optional(),
    collectionMode: z.enum(COLLECTION_MODES),
    confirmation: z.enum(CONFIRMATION_POLICIES),
    implementation: z.enum(IMPLEMENTATION_STATUSES),
    reviewNotes: z.array(z.string()).optional(),
  })
  .strict();

export const GroupDefinitionSchema = z
  .object({
    id: SlugId,
    section: SlugId,
    label: z.string().min(1),
    itemLabel: z.string().min(1),
    /** Records of this group belong to a record of the parent group. */
    parent: SlugId.optional(),
    /** Whether the collection applies at all. Application-level references only. */
    applicability: RuleSchema,
    /** Whether one record applies, given its ancestors. */
    recordApplicability: RuleSchema.optional(),
    minRecords: z.number().int().min(0),
    /** Tags a record may be created with, e.g. person_1 / additional. */
    tags: z.array(SlugId).optional(),
    /** At most one active record may carry these tags. */
    uniqueTags: z.array(SlugId).optional(),
    /** A finished collection must contain an active record with each of these tags. */
    requiredTags: z.array(SlugId).optional(),
    /** The form does not say who is listed: records are picked by a person, never suggested or created by a rule. */
    deliberateSelection: z.boolean().optional(),
    /** Every option selected in `field` (except `ignore`) needs a record whose `recordField` equals it. */
    coversSelection: z.object({ field: FieldId, recordField: FieldId, ignore: z.array(SlugId) }).strict().optional(),
    /** Rows printed on the PDF. The engine is not limited by it. */
    physicalCapacity: z.number().int().min(0),
    idPrefix: z.string().regex(/^[a-z]+$/),
    morePrompt: z.string().min(1),
    implementation: z.enum(IMPLEMENTATION_STATUSES),
    sources: z.array(SourceRefSchema).min(1),
  })
  .strict();

export const SectionDefinitionSchema = z
  .object({
    id: SlugId,
    title: z.string().min(1),
    pages: z.array(z.number().int().min(1)),
    applicability: RuleSchema,
    implementation: z.enum(IMPLEMENTATION_STATUSES),
    notes: z.string().optional(),
  })
  .strict();

/** Who the form is about and who may be answering. Lets wording follow confirmed answers instead of assuming. */
export const PartiesSchema = z
  .object({
    people: z
      .object({
        group: SlugId,
        /** Tag of the person the form addresses as "you". */
        primaryTag: SlugId,
        primaryLabel: z.string().min(1),
        relationshipField: FieldId.optional(),
        /** True only when the person answering is the primary person. */
        selfWhen: RuleSchema,
      })
      .strict(),
    /** The person application-level questions are about. */
    contact: z.object({ nameField: FieldId, fallback: z.string().min(1), selfWhen: RuleSchema }).strict(),
  })
  .strict();

export const FormDefinitionSchema = z
  .object({
    formId: z.string().min(1),
    title: z.string().min(1),
    revision: z.string().min(1),
    schemaVersion: z.string().min(1),
    pageCount: z.number().int().positive(),
    parties: PartiesSchema.optional(),
    /** Array order is form order. */
    sections: z.array(SectionDefinitionSchema).min(1),
    groups: z.array(GroupDefinitionSchema),
    fields: z.array(FieldDefinitionSchema).min(1),
  })
  .strict();

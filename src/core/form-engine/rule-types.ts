import { z } from "zod";

/**
 * Declarative applicability rules. Data only: no functions, no strings to
 * evaluate. Field references are logical field IDs, resolved from the context
 * record: a field of the same group reads the same record, a field of an
 * ancestor group reads that ancestor, an application field reads the
 * application. Any other group needs an explicit collection predicate.
 *
 * Rules are three-valued (true / false / unknown). An unanswered dependency is
 * unknown, never false.
 */
export type RuleScalar = string | boolean | number;

export type Rule =
  | { op: "always" }
  | { op: "eq"; field: string; value: RuleScalar }
  | { op: "neq"; field: string; value: RuleScalar }
  /** Multi-select contains this option. */
  | { op: "contains"; field: string; value: string }
  /** Multi-select contains at least one of these options. */
  | { op: "containsAny"; field: string; values: string[] }
  /** The field has a value. Unanswered is unknown; declined is false. */
  | { op: "exists"; field: string }
  | { op: "and"; rules: Rule[] }
  | { op: "or"; rules: Rule[] }
  | { op: "not"; rule: Rule }
  /** The context record (or its nearest ancestor in `group`) was created with this tag. */
  | { op: "recordTag"; group: string; tag: string }
  /** Collection predicates over all active records of a group. Unknown while the
   *  collection is still open and no record decides the result. */
  | { op: "anyRecord"; group: string; where: Rule }
  | { op: "allRecords"; group: string; where: Rule }
  | { op: "countAtLeast"; group: string; count: number };

const Scalar = z.union([z.string(), z.boolean(), z.number()]);
const Id = z.string().min(1);

export const RuleSchema: z.ZodType<Rule> = z.lazy(() =>
  z.discriminatedUnion("op", [
    z.object({ op: z.literal("always") }).strict(),
    z.object({ op: z.literal("eq"), field: Id, value: Scalar }).strict(),
    z.object({ op: z.literal("neq"), field: Id, value: Scalar }).strict(),
    z.object({ op: z.literal("contains"), field: Id, value: z.string() }).strict(),
    z.object({ op: z.literal("containsAny"), field: Id, values: z.array(z.string()).min(1) }).strict(),
    z.object({ op: z.literal("exists"), field: Id }).strict(),
    z.object({ op: z.literal("and"), rules: z.array(RuleSchema).min(1) }).strict(),
    z.object({ op: z.literal("or"), rules: z.array(RuleSchema).min(1) }).strict(),
    z.object({ op: z.literal("not"), rule: RuleSchema }).strict(),
    z.object({ op: z.literal("recordTag"), group: Id, tag: Id }).strict(),
    z.object({ op: z.literal("anyRecord"), group: Id, where: RuleSchema }).strict(),
    z.object({ op: z.literal("allRecords"), group: Id, where: RuleSchema }).strict(),
    z.object({ op: z.literal("countAtLeast"), group: Id, count: z.number().int().min(1) }).strict(),
  ]),
);

/** Small constructors so form definitions read like the form's instructions. */
export const always: Rule = { op: "always" };
export const eq = (field: string, value: RuleScalar): Rule => ({ op: "eq", field, value });
export const neq = (field: string, value: RuleScalar): Rule => ({ op: "neq", field, value });
export const contains = (field: string, value: string): Rule => ({ op: "contains", field, value });
export const containsAny = (field: string, values: string[]): Rule => ({ op: "containsAny", field, values });
export const exists = (field: string): Rule => ({ op: "exists", field });
export const and = (...rules: Rule[]): Rule => ({ op: "and", rules });
export const or = (...rules: Rule[]): Rule => ({ op: "or", rules });
export const not = (rule: Rule): Rule => ({ op: "not", rule });
export const recordTag = (group: string, tag: string): Rule => ({ op: "recordTag", group, tag });
export const anyRecord = (group: string, where: Rule): Rule => ({ op: "anyRecord", group, where });
export const allRecords = (group: string, where: Rule): Rule => ({ op: "allRecords", group, where });
export const countAtLeast = (group: string, count: number): Rule => ({ op: "countAtLeast", group, count });

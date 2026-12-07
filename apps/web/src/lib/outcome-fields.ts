import { z } from "zod";

// What a call records at the end (spec.outcome_schema): a JSON-schema object the after-call summary fills in.

export const MOST_OUTCOME_FIELDS = 20;
export const LONGEST_OUTCOME_DESCRIPTION = 300;
/** The types the builder writes, plus integer for older specs that have it. */
export const OUTCOME_TYPES = {
  string: "Text",
  number: "Number",
  integer: "Whole number",
  boolean: "Yes / no",
} as const;

export const OutcomeFields = z
  .array(
    z.strictObject({
      name: z
        .string()
        .regex(
          /^[a-z][a-z0-9_]{0,63}$/,
          "Names use lowercase letters, digits and _ (start with a letter).",
        ),
      description: z
        .string()
        .trim()
        .min(1, "Every field needs a description.")
        .max(
          LONGEST_OUTCOME_DESCRIPTION,
          `A description can have up to ${LONGEST_OUTCOME_DESCRIPTION} characters.`,
        ),
      type: z.enum(["string", "number", "integer", "boolean"]),
      required: z.boolean(),
    }),
  )
  .max(
    MOST_OUTCOME_FIELDS,
    `A call can record up to ${MOST_OUTCOME_FIELDS} fields.`,
  )
  .refine((rows) => new Set(rows.map((r) => r.name)).size === rows.length, {
    message: "Two fields have the same name.",
  });
export type OutcomeField = z.infer<typeof OutcomeFields>[number];

type Schema = {
  properties?: Record<string, { type?: string; description?: string }>;
  required?: string[];
};

/** The schema's fields as rows; a property of another type (an enum, say) reads as text. */
export function outcomeFieldsOf(schema: unknown): OutcomeField[] {
  const { properties = {}, required = [] } = schema as Schema;
  return Object.entries(properties).map(([name, p]) => ({
    name,
    description: p.description ?? "",
    type:
      p.type && p.type in OUTCOME_TYPES
        ? (p.type as OutcomeField["type"])
        : "string",
    required: required.includes(name),
  }));
}

/** The schema with these rows: keys the editor doesn't show (on the schema or a kept property) are kept. */
export function withOutcomeFields(schema: unknown, rows: OutcomeField[]) {
  const old = schema as Schema;
  return {
    ...old,
    type: "object" as const,
    properties: Object.fromEntries(
      rows.map((r) => [
        r.name,
        {
          ...old.properties?.[r.name],
          type: r.type,
          description: r.description,
        },
      ]),
    ),
    required: rows.filter((r) => r.required).map((r) => r.name),
  };
}

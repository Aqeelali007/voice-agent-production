import { z } from "zod";

// The owner's own sheet: each header they include becomes one input the agent fills. Pure (no I/O) so the setup
// screen, the tool builder and the executor all agree on one definition.

export const COLUMN_TYPES = [
  "text",
  "number",
  "date",
  "time",
  "phone",
  "email",
] as const;
export type ColumnType = (typeof COLUMN_TYPES)[number];

export const MAX_COLUMNS = 60;
export const MAX_CELL_CHARS = 1000;

const LETTERS = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{1,3}$/);

export function letterNumber(letter: string) {
  return [...letter].reduce(
    (total, character) => total * 26 + character.charCodeAt(0) - 64,
    0,
  );
}

/**
 * Header and description text is data typed by a sheet owner, and it ends up in the agent's tool description.
 * Keep it to one short plain line: no control characters, newlines, markup or code fences.
 */
export function cleanLabel(value: unknown, max: number) {
  return String(value ?? "")
    .replace(/[\p{C}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/[`<>{}[\]\\"]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max)
    .trim();
}

const SheetColumn = z.strictObject({
  key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
  letter: LETTERS,
  header: z.string().trim().min(1).max(80),
  description: z.string().trim().min(1).max(200),
  type: z.enum(COLUMN_TYPES),
  required: z.boolean(),
  // The column the caller's own row is found by (at most one; a phone column).
  callerPhone: z.boolean().optional(),
});
export type SheetColumn = z.infer<typeof SheetColumn>;

export const ColumnConfig = z
  .strictObject({
    headerRow: z.number().int().min(1).max(1000),
    columns: z.array(SheetColumn).min(1).max(MAX_COLUMNS),
  })
  .refine(
    ({ columns }) =>
      new Set(columns.map((c) => c.key)).size === columns.length &&
      new Set(columns.map((c) => c.letter)).size === columns.length &&
      columns.filter((c) => c.callerPhone).length <= 1 &&
      columns.every((c) => !c.callerPhone || c.type === "phone") &&
      columns.every((c) => letterNumber(c.letter) <= 18_278),
  );
export type ColumnConfig = z.infer<typeof ColumnConfig>;

export function parseColumnConfig(value: unknown): ColumnConfig | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const parsed = ColumnConfig.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** A stable ascii key from a header ("Patient name" -> patient_name), unique among `taken`. */
export function keyFromHeader(
  header: string,
  letter: string,
  taken: Set<string>,
) {
  const base =
    header
      .normalize("NFKD")
      .replace(/[^\x00-\x7F]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .replace(/^[0-9]+/, "")
      .slice(0, 30) || `column_${letter.toLowerCase()}`;
  let key = /^[a-z]/.test(base) ? base : `column_${letter.toLowerCase()}`;
  for (let n = 2; taken.has(key); n++) key = `${key.slice(0, 34)}_${n}`;
  taken.add(key);
  return key;
}

const HINT: Record<ColumnType, string> = {
  text: "text",
  number: "a number",
  date: "a date as YYYY-MM-DD",
  time: "a time as HH:MM (24 hour)",
  phone: "a phone number",
  email: "an email address",
};

/** The agent-facing JSON schema: { row: { <key>: {type, description} } }. `partial`: an update, nothing required. */
export function rowToolSchema(config: ColumnConfig, partial: boolean) {
  const properties = Object.fromEntries(
    config.columns.map((c) => [
      c.key,
      {
        type: c.type === "number" ? "number" : "string",
        description: `${c.description} (${HINT[c.type]})${
          c.callerPhone
            ? ". The caller's own number: leave it out on a phone call"
            : ""
        }`,
      },
    ]),
  );
  const required = partial
    ? []
    : config.columns
        .filter((c) => c.required && !c.callerPhone)
        .map((c) => c.key);
  return {
    type: "object" as const,
    properties: {
      row: {
        type: "object",
        properties,
        required,
        additionalProperties: false,
      },
    },
    required: ["row"],
  };
}

/** One line the owner's columns add to the tool description (header text quoted as data). */
export function columnsSummary(config: ColumnConfig) {
  return `Columns of the sheet: ${config.columns
    .map((c) => `"${c.header}" (${c.key})`)
    .join(", ")}.`.slice(0, 1500);
}

const EMAIL = z.email();
const DATE = /^\d{4}-\d\d-\d\d$/;

function cellProblem(type: ColumnType, text: string): boolean {
  if (type === "number") return text === "" || !Number.isFinite(Number(text));
  if (type === "date")
    return (
      !DATE.test(text) ||
      new Date(`${text}T00:00:00Z`).toISOString().slice(0, 10) !== text
    );
  if (type === "time")
    return !/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(text);
  if (type === "phone") return !/^\+?[\d\s().-]{6,25}$/.test(text);
  if (type === "email") return !EMAIL.safeParse(text).success;
  return false;
}

/**
 * Checks the agent's `row` against the CURRENT columns and returns key -> cell value (numbers stay numbers). Unknown keys are dropped;
 * empty values count as not given. Returns undefined when it is not acceptable (a required value is missing, a
 * value has the wrong type or is too long, or nothing usable was given).
 */
export function validateRow(
  config: ColumnConfig,
  row: Record<string, unknown>,
  partial: boolean,
): Record<string, string | number> | undefined {
  const cells: Record<string, string | number> = {};
  for (const column of config.columns) {
    const raw = row[column.key];
    if (raw === undefined || raw === null || raw === "") continue;
    if (typeof raw !== "string" && typeof raw !== "number") return undefined;
    const text = String(raw).trim();
    if (!text) continue;
    if (text.length > MAX_CELL_CHARS || cellProblem(column.type, text))
      return undefined;
    cells[column.key] = column.type === "number" ? Number(text) : text;
  }
  if (!Object.keys(cells).length) return undefined;
  if (
    !partial &&
    config.columns.some(
      (c) => c.required && !c.callerPhone && cells[c.key] === undefined,
    )
  )
    return undefined;
  return cells;
}

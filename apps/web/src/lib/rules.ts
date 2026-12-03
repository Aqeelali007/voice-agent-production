import { z } from "zod";

// The agent's rules (spec.guardrails), as edited on the Training tab. AgentSpec only asks for non-empty text;
// these caps keep the prompt bounded. The longest rule matches what an approved improvement may add.
export const MOST_RULES = 100;
export const LONGEST_RULE = 2000;

const NOT_VALID = "the rules aren't valid.";

/** Trims each rule and drops empty rows, then checks the limits; every message is the user's words. */
export const Rules = z
  .array(z.string({ error: NOT_VALID }), { error: NOT_VALID })
  .max(MOST_RULES * 5, { error: NOT_VALID }) // bounds the work before empty rows are dropped
  .transform((rows) => rows.map((row) => row.trim()).filter(Boolean))
  .pipe(
    z
      .array(
        z.string().max(LONGEST_RULE, {
          error: `keep each rule under ${LONGEST_RULE} characters.`,
        }),
      )
      .max(MOST_RULES, { error: `at most ${MOST_RULES} rules.` }),
  );

/** The rules as they would be saved: trimmed, without empty rows. */
export const cleanRules = (rows: string[]) =>
  rows.map((row) => row.trim()).filter(Boolean);

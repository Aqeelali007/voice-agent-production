import { z } from "zod";

// What the browser and the server both check when an agent is made, and when its prompt is edited later.

/** The spec's limit on `prompt`. */
export const LONGEST_PROMPT = 12_000;
/** The most someone may type for one question. */
export const LONGEST_ANSWER = 1000;

export const PromptText = z
  .string()
  .trim()
  .min(1, "The prompt can't be empty.")
  .max(
    LONGEST_PROMPT,
    `Keep the prompt to ${LONGEST_PROMPT.toLocaleString("en-IN")} characters or fewer.`,
  );

/** Why the prompt can't be saved, if it can't. */
export const promptProblem = (prompt: string) =>
  PromptText.safeParse(prompt).error?.issues[0]?.message ?? null;

/** The session id in /agents/new's URL, or null if there isn't a valid one. */
export const sessionIdFrom = (value: unknown) =>
  z.uuid().safeParse(value).data ?? null;

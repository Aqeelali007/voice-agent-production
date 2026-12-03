"use server";

import { AGENT_TYPES, LANGUAGES } from "@voice/agent-config";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { z } from "zod";

import { PromptText } from "@/lib/creation";
import { Answers } from "@/server/builder/schemas";
import {
  createFromSession,
  type CreationResult,
  type CreationState,
  loadCreation,
  runGeneration,
  savePrompt,
  saveProgress,
  startGeneration,
} from "@/server/creation/creation";
import { requireOrg } from "@/server/tenancy";

// Making an agent (src/server/creation/): each action names its session, and each change the revision the
// page last saw. An invalid request returns only an error: nothing changed, so the page keeps what it has.

export type CreationReply = Partial<CreationResult>;

const Seen = z.strictObject({ sessionId: z.uuid(), revision: z.int().min(0) });
const Generate = Seen.extend({
  type: z.enum(AGENT_TYPES).nullable(),
  description: z
    .string()
    .trim()
    .min(10, "Describe the agent in a sentence or two.")
    .max(2000, "Keep it under 2,000 characters."),
  language: z.enum(LANGUAGES).nullable(),
});
const Progress = Seen.extend({
  position: z.int().min(0),
  answers: Answers.optional(),
});
const Prompt = Seen.extend({ prompt: PromptText.nullable() });

const invalid = (error: z.ZodError) => ({ error: error.issues[0]?.message });

/** Where the session is now; the page asks again while it's generating. */
export async function creationStateAction(
  sessionId: string,
): Promise<CreationState> {
  const scope = await requireOrg();
  const id = Seen.shape.sessionId.safeParse(sessionId);
  return id.success ? loadCreation(scope, id.data) : { stage: "not_found" };
}

/** Generate Agent and Try again. The AI call runs after this returns. */
export async function generateAgentAction(
  input: z.infer<typeof Generate>,
): Promise<CreationReply> {
  const scope = await requireOrg();
  const parsed = Generate.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const { run, ...result } = await startGeneration(scope, parsed.data);
  if (run) after(() => runGeneration(scope, run));
  return result;
}

/** Next, Skip, Previous and Back: the position to go to, with the answer given here, if any. */
export async function saveProgressAction(
  input: z.infer<typeof Progress>,
): Promise<CreationReply> {
  const scope = await requireOrg();
  const parsed = Progress.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  return saveProgress(scope, parsed.data);
}

/** Saves the edited prompt; null is Restore AI version. */
export async function savePromptAction(
  input: z.infer<typeof Prompt>,
): Promise<CreationReply> {
  const scope = await requireOrg();
  const parsed = Prompt.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  return savePrompt(scope, parsed.data);
}

/** Create Agent. Once its stage is "created", the page opens that agent. */
export async function createAgentAction(
  input: z.infer<typeof Seen>,
): Promise<CreationReply> {
  const scope = await requireOrg();
  const parsed = Seen.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const result = await createFromSession(scope, parsed.data);
  if (result.state.stage === "created") revalidatePath("/", "layout"); // the sidebar and command palette list agents
  return result;
}

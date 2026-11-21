"use server";

import { AGENT_TYPES } from "@voice/agent-config";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { startBuilder } from "@/server/builder/builder";
import { overLimit } from "@/server/rate-limit";
import { requireOrg } from "@/server/tenancy";

export type StartState = { error?: string };

const Start = z.object({
  type: z.enum(AGENT_TYPES).nullable(),
  description: z
    .string()
    .trim()
    .min(10, "Describe the agent in a sentence or two.")
    .max(
      2000,
      "Keep it under 2,000 characters; you can add details in the conversation.",
    ),
});

/** Creates the agent from the first description and opens the builder conversation. */
export async function startAgentAction(
  _: StartState,
  form: FormData,
): Promise<StartState> {
  const scope = await requireOrg();
  const parsed = Start.safeParse({
    type: form.get("type") || null,
    description: form.get("description") ?? "",
  });
  if (!parsed.success)
    return { error: parsed.error.issues[0]?.message };
  const limited = await overLimit("builder.message", scope.userId);
  if (limited) return { error: limited };
  const { agentId } = await startBuilder(scope, parsed.data);
  revalidatePath("/", "layout"); // the sidebar and command palette list agents
  redirect(`/agents/${agentId}/builder`); // a failed first reply shows there, with a retry
}

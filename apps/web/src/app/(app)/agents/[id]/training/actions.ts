"use server";

import { refresh, revalidatePath } from "next/cache";
import { z } from "zod";

import { PromptText } from "@/lib/creation";
import { Rules } from "@/lib/rules";
import { same } from "@/lib/versions";
import { saveDraft } from "@/server/agents/agents";
import { requireOrg } from "@/server/tenancy";

/**
 * Replaces the agent's rules (spec.guardrails) in its draft; nothing else in the spec changes. The server checks
 * them again and saveDraft validates the whole spec (the page's checks are a convenience). `from` is the saved
 * rules they were edited from: if the draft has others by now, those are returned as `newer` and kept.
 */
export async function saveRulesAction(
  agentId: string,
  rules: unknown,
  from: unknown,
): Promise<{
  error?: string;
  problems?: number;
  rules?: string[];
  newer?: string[];
}> {
  const scope = await requireOrg();
  const id = z.uuid().safeParse(agentId);
  if (!id.success) return { error: "This agent doesn't exist." };
  const parsed = Rules.safeParse(rules);
  if (!parsed.success)
    return {
      error: `Not saved: ${parsed.error.issues[0]?.message ?? "the rules aren't valid."}`,
    };
  let newer: string[] | undefined;
  const result = await saveDraft(
    scope,
    id.data,
    ({ guardrails }) => {
      if (same(guardrails, parsed.data)) return null; // this save sent again, after its reply was lost
      if (same(guardrails, from)) return { guardrails: parsed.data };
      newer = guardrails;
      return "Not saved: the rules were changed somewhere else.";
    },
    "agent.rules_changed",
  );
  refresh(); // the status in the header may have changed
  revalidatePath("/agents/[id]", "layout"); // Training, Review and the version history show the rules
  return result.error
    ? { ...result, ...(newer && { newer }) }
    : { ...result, rules: parsed.data };
}

/**
 * Replaces the agent's prompt (spec.prompt) in its draft; nothing else in the spec changes. `from` is the
 * saved prompt it was edited from: if the draft has another one by now, that's returned as `newer` and kept.
 */
export async function saveAgentPromptAction(
  agentId: string,
  prompt: unknown,
  from: unknown,
): Promise<{
  error?: string;
  problems?: number;
  prompt?: string;
  newer?: string;
}> {
  const scope = await requireOrg();
  const id = z.uuid().safeParse(agentId);
  if (!id.success) return { error: "This agent doesn't exist." };
  const parsed = PromptText.safeParse(prompt);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message };
  let newer: string | undefined;
  const result = await saveDraft(
    scope,
    id.data,
    (draft) => {
      if (draft.prompt === undefined)
        return "This agent doesn't have a prompt.";
      if (draft.prompt === parsed.data) return null; // this save sent again, after its reply was lost
      if (draft.prompt === from) return { prompt: parsed.data };
      newer = draft.prompt;
      return "Not saved: the prompt was changed somewhere else.";
    },
    "agent.prompt_changed",
  );
  refresh(); // the status in the header may have changed
  revalidatePath("/agents/[id]", "layout"); // Training, Review and the version history show the prompt
  return result.error
    ? { ...result, ...(newer !== undefined && { newer }) }
    : { ...result, prompt: parsed.data };
}

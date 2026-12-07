"use server";

import { refresh, revalidatePath } from "next/cache";
import { z } from "zod";

import { saveVoice, switchToFlexible } from "@/server/agents/voice";
import { requireOrg } from "@/server/tenancy";

/** Saves the languages and voice; the server checks them again (the page's checks are a convenience). */
export async function saveVoiceAction(
  agentId: string,
  settings: unknown,
): Promise<{ error?: string; problems?: number }> {
  const scope = await requireOrg();
  const id = z.uuid().safeParse(agentId);
  if (!id.success) return { error: "This agent doesn't exist." };
  const result = await saveVoice(scope, id.data, settings);
  refresh(); // the status in the header may have changed
  revalidatePath("/agents/[id]", "layout"); // the Voice and Settings tabs both show these settings
  return result;
}

/** Switches an older agent's draft to flexible conversation; the flags are what to review before approving. */
export async function switchToFlexibleAction(
  agentId: string,
): Promise<{ error?: string; flags?: string[] }> {
  const scope = await requireOrg();
  const id = z.uuid().safeParse(agentId);
  if (!id.success) return { error: "This agent doesn't exist." };
  const result = await switchToFlexible(scope, id.data);
  refresh();
  revalidatePath("/agents/[id]", "layout");
  return result;
}

"use server";

import { refresh, revalidatePath } from "next/cache";
import { z } from "zod";

import { saveVoice } from "@/server/agents/voice";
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

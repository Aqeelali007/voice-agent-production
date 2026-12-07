"use server";

import { refresh, revalidatePath } from "next/cache";
import { z } from "zod";

import { saveOutcomeFields } from "@/server/agents/outcome";
import { requireOrg } from "@/server/tenancy";

/** Saves what a call records at the end; the server checks it again (the page's checks are a convenience). */
export async function saveOutcomeFieldsAction(
  agentId: string,
  rows: unknown,
): Promise<{ error?: string; problems?: number }> {
  const scope = await requireOrg();
  const id = z.uuid().safeParse(agentId);
  if (!id.success) return { error: "This agent doesn't exist." };
  const result = await saveOutcomeFields(scope, id.data, rows);
  refresh();
  revalidatePath("/agents/[id]", "layout");
  return result;
}

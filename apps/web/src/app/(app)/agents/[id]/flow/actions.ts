"use server";

import { refresh } from "next/cache";
import { z } from "zod";

import { saveDraftWorkflow } from "@/server/agents/agents";
import { requireOrg } from "@/server/tenancy";

/** Saves the edited flow; the server validates the whole spec again (the browser's check is a convenience). */
export async function saveFlowAction(
  agentId: string,
  workflow: unknown,
): Promise<{ error?: string; problems?: number }> {
  const scope = await requireOrg();
  const id = z.uuid().safeParse(agentId);
  if (!id.success) return { error: "This agent doesn't exist." };
  const result = await saveDraftWorkflow(scope, id.data, workflow);
  refresh(); // the status in the header may have changed
  return result;
}

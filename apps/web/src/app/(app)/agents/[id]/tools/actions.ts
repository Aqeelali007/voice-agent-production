"use server";

import { refresh } from "next/cache";
import { z } from "zod";

import { connectTools } from "@/server/agents/tools";
import { requireOrg } from "@/server/tenancy";

/** Saves which integration each tool calls; the server checks they're this workspace's own. */
export async function connectToolsAction(
  agentId: string,
  connections: unknown,
): Promise<{ error?: string; problems?: number }> {
  const scope = await requireOrg();
  const id = z.uuid().safeParse(agentId);
  if (!id.success) return { error: "This agent doesn't exist." };
  const result = await connectTools(scope, id.data, connections);
  refresh();
  return result;
}

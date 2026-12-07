"use server";

import { refresh } from "next/cache";
import { z } from "zod";

import {
  attachIntegration,
  connectTools,
  mapToolsToNative,
  setIntegrationActions,
  setToolGuidance,
  setToolRole,
} from "@/server/agents/tools";
import { requireOrg } from "@/server/tenancy";

const Id = z.uuid();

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

/** Turns a connected service's actions on or off for this agent's draft (all on = the default). */
export async function setServiceActionsAction(
  agentId: string,
  integrationId: string,
  actionIds: string[],
): Promise<{ error?: string }> {
  const agent = Id.safeParse(agentId);
  const connection = Id.safeParse(integrationId);
  if (!agent.success || !connection.success)
    return { error: "This agent doesn't exist." };
  const result = await setIntegrationActions(
    await requireOrg(),
    agent.data,
    connection.data,
    actionIds,
  );
  refresh();
  return "error" in result ? { error: result.error } : {};
}

/** Adds an already connected service, with all its actions, to this agent's draft. */
export async function attachServiceAction(
  agentId: string,
  integrationId: string,
): Promise<{ error?: string }> {
  const agent = Id.safeParse(agentId);
  const connection = Id.safeParse(integrationId);
  if (!agent.success || !connection.success)
    return { error: "This agent doesn't exist." };
  const result = await attachIntegration(
    await requireOrg(),
    agent.data,
    connection.data,
  );
  refresh();
  return "error" in result && result.error ? { error: result.error } : {};
}

const Mappings = z
  .array(
    z.strictObject({
      toolId: z.string().min(1).max(100),
      connectionId: z.uuid(),
      actionId: z.string().min(1).max(100),
    }),
  )
  .max(50);

/** Makes generic tools the connected service's own actions (the founder's picks, or every clear match). */
export async function mapToolsAction(
  agentId: string,
  picks?: unknown,
): Promise<{ error?: string; mapped?: number }> {
  const agent = Id.safeParse(agentId);
  const chosen = picks === undefined ? undefined : Mappings.safeParse(picks);
  if (!agent.success || (chosen && !chosen.success))
    return { error: "This agent doesn't exist." };
  const result = await mapToolsToNative(
    await requireOrg(),
    agent.data,
    chosen?.data,
  );
  refresh();
  return "error" in result && result.error
    ? { error: result.error }
    : { mapped: result.mapped };
}

/** Saves the owner's own words for when the agent uses one action (owners and admins only). */
export async function setToolGuidanceAction(
  agentId: string,
  toolId: string,
  text: string,
): Promise<{ error?: string }> {
  const agent = Id.safeParse(agentId);
  if (!agent.success || !toolId || typeof text !== "string")
    return { error: "Not saved: write when the agent should use this." };
  const result = await setToolGuidance(
    await requireOrg(),
    agent.data,
    toolId,
    text,
  );
  refresh();
  return "error" in result && result.error ? { error: result.error } : {};
}

const Role = z.enum(["request", "offer", "record"]);

/** Saves when the agent uses one action (in the draft; owners and admins only). */
export async function setToolRoleAction(
  agentId: string,
  toolId: string,
  role: string,
): Promise<{ error?: string }> {
  const agent = Id.safeParse(agentId);
  const chosen = Role.safeParse(role);
  if (!agent.success || !chosen.success || !toolId)
    return { error: "Not saved: choose when the agent should use this." };
  const result = await setToolRole(
    await requireOrg(),
    agent.data,
    toolId,
    chosen.data,
  );
  refresh();
  return "error" in result && result.error ? { error: result.error } : {};
}

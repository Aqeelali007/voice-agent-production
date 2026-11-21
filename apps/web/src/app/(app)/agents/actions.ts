"use server";

import { refresh, revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import type { ConfirmState } from "@/components/confirm-button";
import {
  archiveAgent,
  duplicateAgent,
  restoreVersion,
} from "@/server/agents/agents";
import { approveAgent } from "@/server/agents/approval";
import {
  activateAgent,
  checkAgentHealth,
  deactivateAgent,
  deployVersion,
} from "@/server/agents/deployments";
import type { AgentStatus } from "@/server/agents/lifecycle";
import { startTestSession } from "@/server/runtime/session";
import { addScenario, runScenarios } from "@/server/scenarios/scenarios";
import { requireOrg } from "@/server/tenancy";
import { overLimit } from "@/server/rate-limit";

// Server actions are public endpoints: the workspace comes from the session (requireOrg), and an
// agent id from the client is only ever looked up inside that workspace.

const AgentId = z.uuid();

export async function duplicateAgentAction(agentId: unknown) {
  const scope = await requireOrg();
  const id = AgentId.safeParse(agentId);
  const copyId = id.success ? await duplicateAgent(scope, id.data) : undefined;
  if (!copyId) return refresh(); // gone or not ours: the list re-renders without it
  revalidatePath("/", "layout"); // the sidebar and command palette list agents
  redirect(`/agents/${copyId}`);
}

export async function deleteAgentAction(
  agentId: unknown,
): Promise<ConfirmState> {
  const scope = await requireOrg();
  const id = AgentId.safeParse(agentId);
  if (!id.success) return { error: "This agent doesn't exist." };
  const result = await archiveAgent(scope, id.data);
  if (!result.ok) return { error: result.reason };
  revalidatePath("/", "layout"); // the sidebar and command palette list agents
  redirect("/agents");
}

/** Approves the agent's draft (checks, freeze, setup), then shows the agent with its new status. */
export async function approveAgentAction(
  agentId: unknown,
): Promise<ConfirmState> {
  const scope = await requireOrg();
  const id = AgentId.safeParse(agentId);
  if (!id.success) return { error: "This agent doesn't exist." };
  const result = await approveAgent(scope, id.data);
  if (result.error) return result;
  redirect(`/agents/${id.data}`);
}

/** Makes an earlier approved version the draft again, then opens its review. */
export async function restoreVersionAction(
  agentId: unknown,
  versionId: unknown,
): Promise<ConfirmState> {
  const scope = await requireOrg();
  const ids = z.tuple([AgentId, z.uuid()]).safeParse([agentId, versionId]);
  if (!ids.success) return { error: "This version doesn't exist." };
  const result = await restoreVersion(scope, ...ids.data);
  if ("error" in result) return { error: result.error };
  redirect(`/agents/${ids.data[0]}/review`);
}

/** Go online with the version in use: the page then shows ONLINE, or FAILED with the reason. */
export async function activateAgentAction(
  agentId: unknown,
): Promise<ConfirmState> {
  const scope = await requireOrg();
  const id = AgentId.safeParse(agentId);
  if (!id.success) return { error: "This agent doesn't exist." };
  const result = await activateAgent(scope, id.data);
  if (!result.error) refresh();
  return result;
}

export async function deactivateAgentAction(
  agentId: unknown,
): Promise<ConfirmState> {
  const scope = await requireOrg();
  const id = AgentId.safeParse(agentId);
  if (!id.success) return { error: "This agent doesn't exist." };
  const result = await deactivateAgent(scope, id.data);
  if (!result.error) refresh();
  return result;
}

/** Checks a live agent's health again; the page refreshes itself when the status changes. */
export async function checkHealthAction(
  agentId: unknown,
): Promise<{ status?: AgentStatus }> {
  const scope = await requireOrg();
  const id = AgentId.safeParse(agentId);
  return id.success ? checkAgentHealth(scope, id.data) : {};
}

/** Puts an earlier approved version in use (rollback). */
export async function deployVersionAction(
  agentId: unknown,
  versionId: unknown,
): Promise<ConfirmState> {
  const scope = await requireOrg();
  const ids = z.tuple([AgentId, z.uuid()]).safeParse([agentId, versionId]);
  if (!ids.success) return { error: "This version doesn't exist." };
  const result = await deployVersion(scope, ...ids.data);
  if (!result.error) refresh();
  return result;
}

/** Adds a test scenario to the agent's draft; the server checks it. */
export async function addScenarioAction(
  agentId: unknown,
  scenario: unknown,
): Promise<{ error?: string; problems?: number }> {
  const scope = await requireOrg();
  const id = AgentId.safeParse(agentId);
  if (!id.success) return { error: "This agent doesn't exist." };
  const result = await addScenario(scope, id.data, scenario);
  if (!result.error) refresh();
  return result;
}

/** Plays and judges the draft's test scenarios (a minute or two), then shows the new run. */
export async function runScenariosAction(
  agentId: unknown,
): Promise<{ error?: string }> {
  const scope = await requireOrg();
  const id = AgentId.safeParse(agentId);
  if (!id.success) return { error: "This agent doesn't exist." };
  const limited = await overLimit("scenarios.run", scope.userId);
  if (limited) return { error: limited };
  const result = await runScenarios(scope, id.data);
  if (!result.error) refresh();
  return result;
}

/** A test call with the agent's current draft: a fresh session token and where the voice runtime is. */
export async function startTestCallAction(
  agentId: unknown,
): Promise<{ token?: string; runtimeUrl?: string; error?: string }> {
  const scope = await requireOrg();
  const id = AgentId.safeParse(agentId);
  if (!id.success) return { error: "This agent doesn't exist." };
  const limited = await overLimit("test.call", scope.userId);
  if (limited) return { error: limited };
  return startTestSession(scope, id.data);
}

import { eq, lt } from "drizzle-orm";
import { z } from "zod";

import { db } from "@/db";
import {
  agents,
  agentVersions,
  auditLogs,
  builderSessions,
  callAnalyses,
  callCommitments,
  calls,
  creationSessions,
  documents,
  integrations,
  knowledgeFacts,
  organizations,
  recommendations,
  workspaceSettings,
} from "@/db/schema";
import { audit } from "@/server/agents/agents";
import { type OrgScope, withOrg } from "@/server/tenancy";

// Workspace-wide controls from the brief's security list: how long call records are kept (data retention), and
// all of the workspace's data in one download (data export). Changing or taking them is for owners and admins.

export const RETENTION_DAYS = [30, 90, 365] as const;
const Retention = z.union([
  ...RETENTION_DAYS.map((d) => z.literal(d)),
  z.null(),
]);

const DAY_MS = 24 * 60 * 60 * 1000;

export const canManage = (scope: OrgScope) =>
  scope.role === "owner" || scope.role === "admin";

/** How many days call records are kept; null: until the workspace is deleted. */
export async function callRetention(scope: OrgScope) {
  const [row] = await withOrg(scope.organizationId, (tx) =>
    tx
      .select({ days: workspaceSettings.callRetentionDays })
      .from(workspaceSettings),
  );
  return row?.days ?? null;
}

/** Sets how long call records are kept, and deletes those already older than that. */
export async function setCallRetention(
  scope: OrgScope,
  input: unknown,
): Promise<{ error?: string }> {
  if (!canManage(scope))
    return { error: "Only the workspace's owners and admins can change this." };
  const days = Retention.safeParse(input);
  if (!days.success) return { error: "Choose how long to keep call records." };
  await withOrg(scope.organizationId, async (tx) => {
    await tx
      .insert(workspaceSettings)
      .values({
        organizationId: scope.organizationId,
        callRetentionDays: days.data,
      })
      .onConflictDoUpdate({
        target: workspaceSettings.organizationId,
        set: { callRetentionDays: days.data },
      });
    await audit(
      tx,
      scope,
      "workspace.retention_changed",
      scope.organizationId,
      { days: days.data },
      "workspace",
    );
  });
  await purgeExpiredCalls(scope.organizationId);
  return {};
}

/**
 * Deletes the workspace's call records older than its retention (transcripts, details and summaries go with
 * them). Runs when the setting changes and whenever one of its calls ends; returns how many went.
 */
// shortcut: a workspace that takes no calls keeps expired records until its next call; a daily job over every
// workspace comes with the deployment setup (10.3).
export function purgeExpiredCalls(organizationId: string) {
  return withOrg(organizationId, async (tx) => {
    const [setting] = await tx
      .select({ days: workspaceSettings.callRetentionDays })
      .from(workspaceSettings);
    if (!setting?.days) return 0;
    const gone = await tx
      .delete(calls)
      .where(lt(calls.startedAt, new Date(Date.now() - setting.days * DAY_MS)))
      .returning({ id: calls.id });
    return gone.length;
  });
}

/**
 * Everything the workspace holds, ready to save as JSON: agents with their versions and builder conversations,
 * members' progress making new agents (with the AI's response, their answers and prompt edit),
 * documents (their details; the files stay in storage), facts, integrations (never their secrets), calls with their analyses and follow-ups, recommendations,
 * settings and the activity log. Recorded in that log. Undefined for other members.
 */
export async function exportWorkspace(scope: OrgScope) {
  if (!canManage(scope)) return undefined;
  const [workspace] = await db
    .select({ id: organizations.id, name: organizations.name })
    .from(organizations)
    .where(eq(organizations.id, scope.organizationId));
  return withOrg(scope.organizationId, async (tx) => {
    const data = {
      exportedAt: new Date().toISOString(),
      workspace,
      settings: await tx.select().from(workspaceSettings),
      agents: await tx.select().from(agents),
      agentVersions: await tx.select().from(agentVersions),
      builderConversations: await tx.select().from(builderSessions),
      creationSessions: await tx.select().from(creationSessions),
      documents: await tx.select().from(documents),
      knowledgeFacts: await tx.select().from(knowledgeFacts),
      integrations: await tx.select().from(integrations), // their secrets live in integration_credentials
      calls: await tx.select().from(calls),
      callAnalyses: await tx.select().from(callAnalyses),
      callCommitments: await tx.select().from(callCommitments),
      recommendations: await tx.select().from(recommendations),
      activity: await tx.select().from(auditLogs),
    };
    await audit(
      tx,
      scope,
      "workspace.exported",
      scope.organizationId,
      {},
      "workspace",
    );
    return data;
  });
}

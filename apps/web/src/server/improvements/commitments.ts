import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";

import {
  agents,
  callCommitments,
  calls,
  type CommitmentStatus,
  members,
  users,
} from "@/db/schema";
import { audit } from "@/server/agents/agents";
import { type OrgScope, withOrg } from "@/server/tenancy";

// What agents promised callers (new_features.md 9.3), found by the post-call analysis. Nothing carries them out
// yet, so nothing marks them done: only a person in the workspace does, after doing it.

/** The workspace's commitments, newest first: one call's, or those with a status. */
// shortcut: the newest 200; page through them once workspaces have more.
export function listCommitments(
  scope: OrgScope,
  filter: { callId?: string; status?: CommitmentStatus } = {},
) {
  return withOrg(scope.organizationId, (tx) =>
    tx
      .select({
        commitment: callCommitments,
        agent: agents.name,
        callStartedAt: calls.startedAt,
        responsible: users.name,
      })
      .from(callCommitments)
      .innerJoin(calls, eq(calls.id, callCommitments.callId))
      .innerJoin(agents, eq(agents.id, calls.agentId))
      .leftJoin(users, eq(users.id, callCommitments.responsibleUserId))
      .where(
        and(
          filter.callId ? eq(callCommitments.callId, filter.callId) : undefined,
          filter.status ? eq(callCommitments.status, filter.status) : undefined,
        ),
      )
      .orderBy(desc(callCommitments.createdAt))
      .limit(200),
  );
}

export type CommitmentRow = Awaited<ReturnType<typeof listCommitments>>[number];

const Status = z.enum(["open", "done", "failed"]);
const Update = z.discriminatedUnion("status", [
  z.object({ status: z.enum(["open", "done"]) }),
  z.object({
    status: z.literal("failed"),
    failure_reason: z.string().trim().min(1).max(500),
    retry_eligible: z.boolean(),
  }),
]);

/** A person marks a commitment done, failed (with why, and whether to try again) or open again. */
export async function updateCommitment(
  scope: OrgScope,
  id: string,
  input: unknown,
): Promise<{ error?: string }> {
  const update = Update.safeParse(input);
  if (!update.success)
    return {
      error: Status.safeParse((input as { status?: unknown })?.status).success
        ? "Say why it failed (at most 500 characters)."
        : "Choose done, failed or to do.",
    };
  const { status } = update.data;
  const failed = status === "failed" ? update.data : undefined;
  return withOrg(scope.organizationId, async (tx) => {
    const [row] = await tx
      .update(callCommitments)
      .set({
        status,
        failureReason: failed?.failure_reason ?? null,
        retryEligible: failed?.retry_eligible ?? false,
        updatedBy: scope.userId,
        updatedAt: new Date(),
      })
      .where(eq(callCommitments.id, id))
      .returning({ callId: callCommitments.callId });
    if (!row) return { error: "This follow-up doesn't exist." };
    await audit(
      tx,
      scope,
      "follow_up.status_changed",
      row.callId,
      {
        followUp: id,
        status,
      },
      "call",
    );
    return {};
  });
}

/** Who in the workspace sees to a commitment; null for nobody. Only the workspace's members can. */
export async function assignCommitment(
  scope: OrgScope,
  id: string,
  userId: string | null,
): Promise<{ error?: string }> {
  return withOrg(scope.organizationId, async (tx) => {
    if (userId) {
      const [member] = await tx
        .select({ id: members.id })
        .from(members)
        .where(
          and(
            eq(members.organizationId, scope.organizationId),
            eq(members.userId, userId),
          ),
        );
      if (!member) return { error: "Choose someone in this workspace." };
    }
    const [row] = await tx
      .update(callCommitments)
      .set({
        responsibleUserId: userId,
        updatedBy: scope.userId,
        updatedAt: new Date(),
      })
      .where(eq(callCommitments.id, id))
      .returning({ id: callCommitments.id });
    return row ? {} : { error: "This follow-up doesn't exist." };
  });
}

/** The workspace's members, for choosing who sees to a follow-up. */
export function workspaceMembers(scope: OrgScope) {
  return withOrg(scope.organizationId, (tx) =>
    tx
      .select({ id: users.id, name: users.name })
      .from(members)
      .innerJoin(users, eq(users.id, members.userId))
      .where(eq(members.organizationId, scope.organizationId))
      .orderBy(users.name),
  );
}

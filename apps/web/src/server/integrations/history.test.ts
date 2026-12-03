import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { describe, expect, test } from "vitest";

import { db } from "@/db";
import {
  agents,
  calls,
  integrationExecutions,
  integrations,
  users,
} from "@/db/schema";
import { createAgent } from "@/server/agents/agents";
import { listExecutions } from "@/server/integrations/history";
import { startingOrganization } from "@/server/organizations";
import { type OrgScope, withOrg } from "@/server/tenancy";

async function newScope(): Promise<OrgScope> {
  const [user] = await db
    .insert(users)
    .values({ name: "Owner", email: `${randomUUID()}@example.com` })
    .returning({ id: users.id });
  return { userId: user!.id, ...(await startingOrganization(user!.id)) };
}

async function seed(scope: OrgScope) {
  const agentId = await createAgent(scope);
  return withOrg(scope.organizationId, async (tx) => {
    const [agent] = await tx
      .select()
      .from(agents)
      .where(eq(agents.id, agentId));
    const [integration] = await tx
      .insert(integrations)
      .values({
        organizationId: scope.organizationId,
        name: "Orders",
        method: "POST",
        url: `https://${randomUUID()}.example.test`,
        auth: "none",
        createdBy: scope.userId,
      })
      .returning();
    const callId = randomUUID();
    await tx.insert(calls).values({
      id: callId,
      organizationId: scope.organizationId,
      agentId,
      versionId: agent!.draftVersionId!,
      mode: "voice",
    });
    await tx.insert(integrationExecutions).values({
      organizationId: scope.organizationId,
      integrationId: integration!.id,
      provider: "custom_api",
      actionId: "execute",
      actionVersion: "1",
      agentId,
      agentVersionId: agent!.draftVersionId!,
      callId,
      idempotencyKey: randomUUID(),
      payloadHash: "a".repeat(64),
      status: "failed",
      durationMs: 12,
      providerReference: "crm-lead:42",
      diagnosticSummary: "Rejected: Authorization: Bearer sk-live-SECRET",
      normalizedResult: {
        ok: false,
        ms: 12,
        body: { apiKey: "sk-live-BODYSECRET", raw: "full provider payload" },
      },
    });
    return { integrationId: integration!.id, callId, agentId };
  });
}

describe("integration execution history", () => {
  test("lists one workspace's sanitized rows by integration and by call", async () => {
    const scope = await newScope();
    const { integrationId, callId, agentId } = await seed(scope);

    const byIntegration = await listExecutions(scope, { integrationId });
    expect(byIntegration).toHaveLength(1);
    expect(byIntegration[0]).toMatchObject({
      status: "failed",
      callId,
      agentId,
      providerReference: "crm-lead:42",
    });
    expect(await listExecutions(scope, { callId })).toHaveLength(1);
    expect(await listExecutions(scope, { callId: randomUUID() })).toEqual([]);

    const output = JSON.stringify(byIntegration);
    for (const leaked of [
      "sk-live",
      "SECRET",
      "full provider payload",
      "a".repeat(64),
      "payloadHash",
      "idempotency",
    ])
      expect(output).not.toContain(leaked);
  });

  test("another workspace cannot reach the history", async () => {
    const owner = await newScope();
    const { integrationId, callId } = await seed(owner);
    const other = await newScope();

    expect(await listExecutions(other, { integrationId })).toEqual([]);
    expect(await listExecutions(other, { callId })).toEqual([]);
    expect(await listExecutions(other, {})).toEqual([]);
  });
});

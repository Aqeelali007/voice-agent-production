import { eq, sql } from "drizzle-orm";
import { describe, expect, test } from "vitest";

import { db } from "@/db";
import {
  agentActionGrants,
  agentVersions,
  agents,
  calls,
  integrationCredentials,
  integrationExecutions,
  integrations,
  organizations,
  users,
} from "@/db/schema";
import { startingOrganization } from "@/server/organizations";
import { withOrg } from "@/server/tenancy";

async function newScope(name: string) {
  const [user] = await db
    .insert(users)
    .values({ name, email: `${crypto.randomUUID()}@example.com` })
    .returning({ id: users.id });
  return {
    userId: user!.id,
    ...(await startingOrganization(user!.id)),
  };
}

async function newExecutionGraph(
  organizationId: string,
  name: string,
  provider = "google_calendar",
) {
  const [connection] = await withOrg(organizationId, (tx) =>
    tx
      .insert(integrations)
      .values({
        organizationId,
        name: `${name} connection`,
        provider,
        method: "GET",
        url: `https://${crypto.randomUUID()}.example.test`,
      })
      .returning(),
  );
  const [agent] = await withOrg(organizationId, (tx) =>
    tx
      .insert(agents)
      .values({ organizationId, name: `${name} agent` })
      .returning(),
  );
  const [version] = await withOrg(organizationId, (tx) =>
    tx
      .insert(agentVersions)
      .values({
        organizationId,
        agentId: agent!.id,
        number: 1,
      })
      .returning(),
  );
  const callId = crypto.randomUUID();
  await withOrg(organizationId, (tx) =>
    tx.insert(calls).values({
      id: callId,
      organizationId,
      agentId: agent!.id,
      versionId: version!.id,
      mode: "voice",
    }),
  );

  return {
    connection: connection!,
    agent: agent!,
    version: version!,
    callId,
    execution: {
      organizationId,
      integrationId: connection!.id,
      provider: connection!.provider,
      actionId: "create_event",
      actionVersion: "google_calendar.create_event.v1",
      agentId: agent!.id,
      agentVersionId: version!.id,
      callId,
      idempotencyKey: `${name}-execution`,
      payloadHash: "a".repeat(64),
      status: "in_progress" as const,
    },
  };
}

describe("action integration persistence", () => {
  test("extends existing Custom API rows without replacing their credential", async () => {
    const scope = await newScope("Existing Custom API");

    const [connection] = await withOrg(scope.organizationId, (tx) =>
      tx
        .insert(integrations)
        .values({
          organizationId: scope.organizationId,
          name: "Orders",
          method: "POST",
          url: "https://orders.example.test",
          auth: "bearer",
        })
        .returning(),
    );
    await withOrg(scope.organizationId, (tx) =>
      tx.insert(integrationCredentials).values({
        integrationId: connection!.id,
        organizationId: scope.organizationId,
        secret: "existing.envelope",
      }),
    );

    const [stored] = await withOrg(scope.organizationId, (tx) =>
      tx
        .select()
        .from(integrationCredentials)
        .where(eq(integrationCredentials.integrationId, connection!.id)),
    );
    expect(connection).toMatchObject({
      provider: "custom_api",
      connectionStatus: "connected",
      grantedScopes: [],
    });
    expect(stored).toMatchObject({
      secret: "existing.envelope",
      credentialKind: "custom_api_secret",
      credentialState: "ready",
    });
  });

  test("persists grants and tenant-scoped idempotent execution history", async () => {
    const scope = await newScope("Action persistence");
    const graph = await newExecutionGraph(scope.organizationId, "booking");
    const { agent, connection, version } = graph;

    const [grant] = await withOrg(scope.organizationId, (tx) =>
      tx
        .insert(agentActionGrants)
        .values({
          organizationId: scope.organizationId,
          agentId: agent!.id,
          agentVersionId: version!.id,
          integrationId: connection!.id,
          provider: "google_calendar",
          actionId: "create_event",
        })
        .returning(),
    );
    await withOrg(scope.organizationId, (tx) =>
      tx
        .update(agentActionGrants)
        .set({
          enabled: false,
          revokedAt: new Date(),
          revocationReason: "disabled by owner",
        })
        .where(eq(agentActionGrants.id, grant!.id)),
    );
    await withOrg(scope.organizationId, (tx) =>
      tx.insert(integrationExecutions).values({
        ...graph.execution,
        idempotencyKey: "booking-123",
      }),
    );

    await expect(
      withOrg(scope.organizationId, (tx) =>
        tx.insert(integrationExecutions).values({
          ...graph.execution,
          idempotencyKey: "booking-123",
          payloadHash: "b".repeat(64),
        }),
      ),
    ).rejects.toThrow();

    const other = await newScope("Same key, other workspace");
    const otherGraph = await newExecutionGraph(
      other.organizationId,
      "other-booking",
    );
    await withOrg(other.organizationId, (tx) =>
      tx
        .insert(integrationExecutions)
        .values({ ...otherGraph.execution, idempotencyKey: "booking-123" }),
    );
    expect(
      await withOrg(scope.organizationId, (tx) =>
        tx.select().from(integrationExecutions),
      ),
    ).toHaveLength(1);
    expect(
      await withOrg(other.organizationId, (tx) =>
        tx.select().from(integrationExecutions),
      ),
    ).toHaveLength(1);
  });

  test("keeps grant assignments immutable while allowing one-way revocation", async () => {
    const scope = await newScope("Immutable action grant");
    const graph = await newExecutionGraph(scope.organizationId, "immutable");
    const [grant] = await withOrg(scope.organizationId, (tx) =>
      tx
        .insert(agentActionGrants)
        .values({
          organizationId: scope.organizationId,
          agentId: graph.agent.id,
          agentVersionId: graph.version.id,
          integrationId: graph.connection.id,
          provider: "google_calendar",
          actionId: "create_event",
        })
        .returning(),
    );

    await expect(
      withOrg(scope.organizationId, (tx) =>
        tx
          .update(agentActionGrants)
          .set({ actionId: "cancel_event" })
          .where(eq(agentActionGrants.id, grant!.id)),
      ),
    ).rejects.toThrow();
    const [unchanged] = await withOrg(scope.organizationId, (tx) =>
      tx
        .select()
        .from(agentActionGrants)
        .where(eq(agentActionGrants.id, grant!.id)),
    );
    expect(unchanged?.actionId).toBe("create_event");

    const [revoked] = await withOrg(scope.organizationId, (tx) =>
      tx
        .update(agentActionGrants)
        .set({
          enabled: false,
          revokedAt: new Date(),
          revocationReason: "disabled by owner",
        })
        .where(eq(agentActionGrants.id, grant!.id))
        .returning(),
    );
    expect(revoked).toMatchObject({
      enabled: false,
      revokedAt: expect.any(Date),
      revocationReason: "disabled by owner",
    });

    await expect(
      withOrg(scope.organizationId, (tx) =>
        tx
          .update(agentActionGrants)
          .set({
            enabled: true,
            revokedAt: null,
            revocationReason: null,
          })
          .where(eq(agentActionGrants.id, grant!.id)),
      ),
    ).rejects.toThrow();
    await expect(
      withOrg(scope.organizationId, (tx) =>
        tx
          .update(agentActionGrants)
          .set({ revocationReason: "rewritten reason" })
          .where(eq(agentActionGrants.id, grant!.id)),
      ),
    ).rejects.toThrow();
  });

  test("rejects direct deletion of a live action grant", async () => {
    const scope = await newScope("Direct grant deletion");
    const graph = await newExecutionGraph(
      scope.organizationId,
      "direct-delete",
    );
    const [grant] = await withOrg(scope.organizationId, (tx) =>
      tx
        .insert(agentActionGrants)
        .values({
          organizationId: scope.organizationId,
          agentId: graph.agent.id,
          agentVersionId: graph.version.id,
          integrationId: graph.connection.id,
          provider: "google_calendar",
          actionId: "create_event",
        })
        .returning(),
    );

    await expect(
      withOrg(scope.organizationId, (tx) =>
        tx.delete(agentActionGrants).where(eq(agentActionGrants.id, grant!.id)),
      ),
    ).rejects.toThrow();
    expect(
      await withOrg(scope.organizationId, (tx) =>
        tx
          .select()
          .from(agentActionGrants)
          .where(eq(agentActionGrants.id, grant!.id)),
      ),
    ).toHaveLength(1);
  });

  test.each(["agent", "version", "integration", "workspace"] as const)(
    "allows the grant FK cascade when its owning %s is deleted",
    async (owner) => {
      const scope = await newScope(`Cascade grant ${owner}`);
      const graph = await newExecutionGraph(
        scope.organizationId,
        `cascade-${owner}`,
      );
      await withOrg(scope.organizationId, (tx) =>
        tx.insert(agentActionGrants).values({
          organizationId: scope.organizationId,
          agentId: graph.agent.id,
          agentVersionId: graph.version.id,
          integrationId: graph.connection.id,
          provider: "google_calendar",
          actionId: "create_event",
        }),
      );

      await withOrg(scope.organizationId, async (tx) => {
        if (owner === "agent")
          await tx.delete(agents).where(eq(agents.id, graph.agent.id));
        else if (owner === "version")
          await tx
            .delete(agentVersions)
            .where(eq(agentVersions.id, graph.version.id));
        else if (owner === "integration")
          await tx
            .delete(integrations)
            .where(eq(integrations.id, graph.connection.id));
        else
          await tx
            .delete(organizations)
            .where(eq(organizations.id, scope.organizationId));
      });

      expect(
        await withOrg(scope.organizationId, (tx) =>
          tx.select().from(agentActionGrants),
        ),
      ).toHaveLength(0);
    },
  );

  test("bounds persisted normalized execution results", async () => {
    const scope = await newScope("Normalized execution result");
    const graph = await newExecutionGraph(scope.organizationId, "normalized");

    const [saved] = await withOrg(scope.organizationId, (tx) =>
      tx
        .insert(integrationExecutions)
        .values({
          ...graph.execution,
          status: "success",
          normalizedResult: {
            ok: true,
            ms: 4,
            status: 200,
            body: { id: "provider-reference" },
          },
        })
        .returning(),
    );
    expect(saved?.normalizedResult).toEqual({
      ok: true,
      ms: 4,
      status: 200,
      body: { id: "provider-reference" },
    });

    await expect(
      withOrg(scope.organizationId, (tx) =>
        tx.insert(integrationExecutions).values({
          ...graph.execution,
          idempotencyKey: `${graph.execution.idempotencyKey}-large`,
          normalizedResult: { ok: true, ms: 4, body: "x".repeat(5000) },
        }),
      ),
    ).rejects.toThrow();
  });

  test("forces row-level security on action tables", async () => {
    const result = await db.execute<{
      table: string;
      enabled: boolean;
      forced: boolean;
    }>(sql`
      select relname as table, relrowsecurity as enabled, relforcerowsecurity as forced
      from pg_class
      where relname in ('agent_action_grants', 'integration_executions')`);

    expect(result.rows).toHaveLength(2);
    for (const table of result.rows)
      expect(table).toMatchObject({ enabled: true, forced: true });
  });

  test("rejects execution references that do not currently belong together", async () => {
    const local = await newScope("Execution relationships");
    const localGraph = await newExecutionGraph(
      local.organizationId,
      "local-relationship",
    );
    const siblingGraph = await newExecutionGraph(
      local.organizationId,
      "sibling-relationship",
      "custom_api",
    );
    const other = await newScope("Foreign execution relationships");
    const otherGraph = await newExecutionGraph(
      other.organizationId,
      "foreign-relationship",
    );

    const mismatches = [
      {
        ...localGraph.execution,
        integrationId: otherGraph.connection.id,
      },
      {
        ...localGraph.execution,
        provider: "google_sheets",
      },
      {
        ...localGraph.execution,
        agentId: otherGraph.agent.id,
        agentVersionId: otherGraph.version.id,
        callId: otherGraph.callId,
      },
      {
        ...localGraph.execution,
        agentVersionId: siblingGraph.version.id,
      },
      {
        ...localGraph.execution,
        callId: siblingGraph.callId,
      },
      {
        ...localGraph.execution,
        callId: crypto.randomUUID(),
      },
    ];

    for (const [index, values] of mismatches.entries()) {
      await expect(
        withOrg(local.organizationId, (tx) =>
          tx.insert(integrationExecutions).values({
            ...values,
            idempotencyKey: `mismatch-${index}`,
          }),
        ),
      ).rejects.toThrow();
    }
  });

  test("revalidates execution relationships on update", async () => {
    const scope = await newScope("Execution update relationship");
    const graph = await newExecutionGraph(scope.organizationId, "update");
    const [execution] = await withOrg(scope.organizationId, (tx) =>
      tx.insert(integrationExecutions).values(graph.execution).returning(),
    );

    await expect(
      withOrg(scope.organizationId, (tx) =>
        tx
          .update(integrationExecutions)
          .set({ provider: "google_sheets" })
          .where(eq(integrationExecutions.id, execution!.id)),
      ),
    ).rejects.toThrow();
  });

  test("retains execution history after referenced entities are deleted", async () => {
    const scope = await newScope("Deleted execution relationships");
    const graph = await newExecutionGraph(scope.organizationId, "deleted");
    const [execution] = await withOrg(scope.organizationId, (tx) =>
      tx.insert(integrationExecutions).values(graph.execution).returning(),
    );

    await withOrg(scope.organizationId, (tx) =>
      tx.delete(agents).where(eq(agents.id, graph.agent.id)),
    );
    await withOrg(scope.organizationId, (tx) =>
      tx.delete(integrations).where(eq(integrations.id, graph.connection.id)),
    );

    const stored = await withOrg(scope.organizationId, (tx) =>
      tx.select({ id: integrationExecutions.id }).from(integrationExecutions),
    );
    expect(stored).toEqual([{ id: execution!.id }]);
  });

  test("allows status-only updates after referenced entities are deleted", async () => {
    const scope = await newScope("Updated historical execution");
    const graph = await newExecutionGraph(scope.organizationId, "historical");
    const [execution] = await withOrg(scope.organizationId, (tx) =>
      tx.insert(integrationExecutions).values(graph.execution).returning(),
    );

    await withOrg(scope.organizationId, (tx) =>
      tx.delete(agents).where(eq(agents.id, graph.agent.id)),
    );
    await withOrg(scope.organizationId, (tx) =>
      tx.delete(integrations).where(eq(integrations.id, graph.connection.id)),
    );

    const [updated] = await withOrg(scope.organizationId, (tx) =>
      tx
        .update(integrationExecutions)
        .set({ status: "success" })
        .where(eq(integrationExecutions.id, execution!.id))
        .returning({ status: integrationExecutions.status }),
    );

    expect(updated).toEqual({ status: "success" });
  });

  test("rejects grant agents and integrations from another tenant", async () => {
    const local = await newScope("Local grant scope");
    const other = await newScope("Other grant scope");
    const [localAgent] = await withOrg(local.organizationId, (tx) =>
      tx
        .insert(agents)
        .values({
          organizationId: local.organizationId,
          name: "Local agent",
        })
        .returning(),
    );
    const [localVersion] = await withOrg(local.organizationId, (tx) =>
      tx
        .insert(agentVersions)
        .values({
          organizationId: local.organizationId,
          agentId: localAgent!.id,
          number: 1,
        })
        .returning(),
    );
    const [localIntegration] = await withOrg(local.organizationId, (tx) =>
      tx
        .insert(integrations)
        .values({
          organizationId: local.organizationId,
          name: "Local connection",
          provider: "google_calendar",
          method: "GET",
          url: "https://local.example.test",
        })
        .returning(),
    );
    const [otherAgent] = await withOrg(other.organizationId, (tx) =>
      tx
        .insert(agents)
        .values({
          organizationId: other.organizationId,
          name: "Other agent",
        })
        .returning(),
    );
    const [otherVersion] = await withOrg(other.organizationId, (tx) =>
      tx
        .insert(agentVersions)
        .values({
          organizationId: other.organizationId,
          agentId: otherAgent!.id,
          number: 1,
        })
        .returning(),
    );
    const [otherIntegration] = await withOrg(other.organizationId, (tx) =>
      tx
        .insert(integrations)
        .values({
          organizationId: other.organizationId,
          name: "Other connection",
          provider: "google_calendar",
          method: "GET",
          url: "https://other.example.test",
        })
        .returning(),
    );

    await expect(
      withOrg(local.organizationId, (tx) =>
        tx.insert(agentActionGrants).values({
          organizationId: local.organizationId,
          agentId: otherAgent!.id,
          agentVersionId: otherVersion!.id,
          integrationId: localIntegration!.id,
          provider: localIntegration!.provider,
          actionId: "create_event",
        }),
      ),
    ).rejects.toThrow();
    await expect(
      withOrg(local.organizationId, (tx) =>
        tx.insert(agentActionGrants).values({
          organizationId: local.organizationId,
          agentId: localAgent!.id,
          agentVersionId: localVersion!.id,
          integrationId: otherIntegration!.id,
          provider: otherIntegration!.provider,
          actionId: "create_event",
        }),
      ),
    ).rejects.toThrow();
  });

  test("rejects versions belonging to another agent", async () => {
    const scope = await newScope("Wrong agent version");
    const [firstAgent, secondAgent] = await withOrg(
      scope.organizationId,
      (tx) =>
        tx
          .insert(agents)
          .values([
            { organizationId: scope.organizationId, name: "First agent" },
            { organizationId: scope.organizationId, name: "Second agent" },
          ])
          .returning(),
    );
    const [version] = await withOrg(scope.organizationId, (tx) =>
      tx
        .insert(agentVersions)
        .values({
          organizationId: scope.organizationId,
          agentId: secondAgent!.id,
          number: 1,
        })
        .returning(),
    );
    const [connection] = await withOrg(scope.organizationId, (tx) =>
      tx
        .insert(integrations)
        .values({
          organizationId: scope.organizationId,
          name: "Calendar",
          provider: "google_calendar",
          method: "GET",
          url: "https://calendar.example.test",
        })
        .returning(),
    );

    await expect(
      withOrg(scope.organizationId, (tx) =>
        tx.insert(agentActionGrants).values({
          organizationId: scope.organizationId,
          agentId: firstAgent!.id,
          agentVersionId: version!.id,
          integrationId: connection!.id,
          provider: connection!.provider,
          actionId: "create_event",
        }),
      ),
    ).rejects.toThrow();
  });

  test("rejects a provider that does not identify the selected integration", async () => {
    const scope = await newScope("Wrong grant provider");
    const [agent] = await withOrg(scope.organizationId, (tx) =>
      tx
        .insert(agents)
        .values({ organizationId: scope.organizationId, name: "Agent" })
        .returning(),
    );
    const [version] = await withOrg(scope.organizationId, (tx) =>
      tx
        .insert(agentVersions)
        .values({
          organizationId: scope.organizationId,
          agentId: agent!.id,
          number: 1,
        })
        .returning(),
    );
    const [connection] = await withOrg(scope.organizationId, (tx) =>
      tx
        .insert(integrations)
        .values({
          organizationId: scope.organizationId,
          name: "Calendar",
          provider: "google_calendar",
          method: "GET",
          url: "https://calendar.example.test",
        })
        .returning(),
    );

    await expect(
      withOrg(scope.organizationId, (tx) =>
        tx.insert(agentActionGrants).values({
          organizationId: scope.organizationId,
          agentId: agent!.id,
          agentVersionId: version!.id,
          integrationId: connection!.id,
          provider: "google_sheets",
          actionId: "append_lead",
        }),
      ),
    ).rejects.toThrow();
  });
});

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import type { AgentSpec, Tool } from "@voice/agent-config";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { db } from "@/db";
import {
  agentActionGrants,
  agents,
  agentVersions,
  calls,
  integrationCredentials,
  integrationExecutions,
  integrations,
  members,
  users,
} from "@/db/schema";
import { createAgent } from "@/server/agents/agents";
import { callEndpoint } from "@/server/integrations/http";
import { executeTool } from "@/server/integrations/integrations";
import { executeGoogleCalendarAction } from "@/server/integrations/providers/google-calendar";
import { executeGoogleSheetsAction } from "@/server/integrations/providers/google-sheets";
import { createZohoCrmLead } from "@/server/integrations/providers/zoho-crm";
import { canonical } from "@/lib/versions";
import {
  dispatchWithGrantLock,
  hasIntactApproval,
} from "@/server/integrations/execute";
import { runTool } from "@/server/runtime/runtime";
import { startingOrganization } from "@/server/organizations";
import { rehearsalKey } from "@/server/telephony/caller-key";
import type { Session } from "@/server/runtime/session";
import { type OrgScope, withOrg } from "@/server/tenancy";

vi.mock("@/server/integrations/http", () => ({
  callEndpoint: vi.fn(),
}));
vi.mock("@/server/integrations/providers/google-calendar", () => ({
  executeGoogleCalendarAction: vi.fn(),
}));
vi.mock("@/server/integrations/providers/google-sheets", () => ({
  executeGoogleSheetsAction: vi.fn(),
}));
vi.mock("@/server/integrations/providers/zoho-crm", () => ({
  createZohoCrmLead: vi.fn(),
  updateZohoCrmLead: vi.fn(),
}));

const gasSpec = (): AgentSpec =>
  JSON.parse(
    readFileSync(
      new URL(
        "../../../../../packages/agent-config/fixtures/spec/valid/gas-support-telugu.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );

const hashSpec = (spec: AgentSpec) =>
  createHash("sha256")
    .update(JSON.stringify(canonical(spec)))
    .digest("hex");

async function newScope(): Promise<OrgScope> {
  const [user] = await db
    .insert(users)
    .values({ name: "Owner", email: `${randomUUID()}@example.com` })
    .returning({ id: users.id });
  return { userId: user!.id, ...(await startingOrganization(user!.id)) };
}

async function graph(
  scope: OrgScope,
  tool: Tool,
  options: {
    provider?: "custom_api" | "google_calendar" | "google_sheets" | "zoho_crm";
    settings?: Record<string, string>;
    scopes?: string[];
    approved?: boolean;
    approvalCorruption?: "hash" | "spec";
    grant?: boolean; // false: no grant row (a draft has none)
  } = {},
) {
  const agentId = await createAgent(scope);
  const spec = gasSpec();
  spec.tools = [tool];
  const [integration] = await withOrg(scope.organizationId, async (tx) => {
    const [agent] = await tx
      .select()
      .from(agents)
      .where(eq(agents.id, agentId));
    const [version] = await tx
      .select()
      .from(agentVersions)
      .where(eq(agentVersions.id, agent!.draftVersionId!));
    await tx
      .update(agentVersions)
      .set({ spec })
      .where(eq(agentVersions.id, version!.id));
    return tx
      .insert(integrations)
      .values({
        organizationId: scope.organizationId,
        name: `${options.provider ?? "custom_api"} connection`,
        provider: options.provider ?? "custom_api",
        connectionStatus: "connected",
        providerAccountId:
          options.provider && options.provider !== "custom_api"
            ? "account-123"
            : null,
        grantedScopes: options.scopes ?? [],
        connectionSettings: options.settings ?? {},
        method: "POST",
        url: `https://${randomUUID()}.example.test`,
        auth: "none",
        createdBy: scope.userId,
      })
      .returning();
  });
  if (!integration) throw new Error("No integration.");
  const connectedTool = { ...tool, integration_id: integration.id };
  const [agent] = await withOrg(scope.organizationId, (tx) =>
    tx.select().from(agents).where(eq(agents.id, agentId)),
  );
  await withOrg(scope.organizationId, async (tx) => {
    const stored = gasSpec();
    stored.tools = [connectedTool];
    const isApproved =
      options.provider !== undefined &&
      options.provider !== "custom_api" &&
      options.approved !== false;
    const storedSpecHash = isApproved ? hashSpec(stored) : null;
    if (options.approvalCorruption === "spec")
      stored.agent.description += " modified after approval";
    await tx
      .update(agentVersions)
      .set({
        spec: stored,
        state: isApproved ? "approved" : "draft",
        specHash:
          isApproved && options.approvalCorruption === "hash"
            ? "0".repeat(64)
            : storedSpecHash,
        approvedBy: isApproved ? scope.userId : null,
        approvedAt: isApproved ? new Date() : null,
      })
      .where(eq(agentVersions.id, agent!.draftVersionId!));
  });
  const session: Session = {
    sid: randomUUID(),
    org: scope.organizationId,
    user: scope.userId,
    agent: agentId,
    version: agent!.draftVersionId!,
    exp: Math.floor(Date.now() / 1000) + 600,
  };
  await withOrg(scope.organizationId, (tx) =>
    tx.insert(calls).values({
      id: session.sid,
      organizationId: scope.organizationId,
      agentId: session.agent,
      versionId: session.version,
      mode: "voice",
    }),
  );
  if (options.provider && options.provider !== "custom_api") {
    await withOrg(scope.organizationId, async (tx) => {
      await tx.insert(integrationCredentials).values({
        integrationId: integration.id,
        organizationId: scope.organizationId,
        secret: "not-used-by-mocked-adapter",
        credentialKind: "oauth_tokens",
        credentialState: "ready",
      });
      if (options.grant !== false)
        await tx.insert(agentActionGrants).values({
          organizationId: scope.organizationId,
          agentId: session.agent,
          agentVersionId: session.version,
          integrationId: integration.id,
          provider: options.provider!,
          actionId: connectedTool.action_id!,
        });
    });
  }
  return { tool: connectedTool, integration, session };
}

const customTool: Tool = {
  id: "check_order",
  name: "Check order",
  description: "Checks an order.",
  input_schema: {
    type: "object",
    properties: { phone: { type: "string" } },
    required: ["phone"],
  },
  integration_id: null,
};

function executeAttempt(
  scope: OrgScope,
  tool: Tool,
  input: Record<string, unknown>,
  session: Session,
  attemptKey: string,
) {
  return (
    executeTool as unknown as (
      scope: OrgScope,
      tool: Tool,
      input: Record<string, unknown>,
      session: Session,
      attemptKey: string,
    ) => ReturnType<typeof executeTool>
  )(scope, tool, input, session, attemptKey);
}

beforeEach(() => {
  vi.stubEnv("CREDENTIALS_KEY", randomBytes(32).toString("base64"));
  vi.mocked(callEndpoint).mockResolvedValue({
    ok: true,
    status: 200,
    ms: 7,
    body: { status: "delivered" },
  });
  vi.mocked(executeGoogleCalendarAction).mockResolvedValue({
    ok: true,
    outcome: "completed",
    actionId: "create_event",
    result: {
      kind: "calendar_event",
      eventId: "event-1",
      calendarId: "primary",
      timeZone: "Asia/Kolkata",
      startAt: "2026-12-02T10:00:00",
      endAt: "2026-12-02T10:30:00",
    },
    reference: {
      provider: "google_calendar",
      resourceType: "event",
      resourceId: "event-1",
      calendarId: "primary",
    },
  });
  vi.mocked(executeGoogleSheetsAction).mockResolvedValue({
    kind: "sheet_row",
    spreadsheetId: "sheet-1",
    sheetName: "Leads",
    range: "Leads!A2:G2",
    rowNumber: 2,
  });
  vi.mocked(createZohoCrmLead).mockResolvedValue({
    kind: "crm_lead",
    leadId: "zoho-1",
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("integration execution coordination", () => {
  test("a safe_read tool is refused once its API no longer uses GET", async () => {
    const scope = await newScope();
    const { tool, session } = await graph(scope, {
      ...customTool,
      idempotency_mode: "safe_read",
    }); // the stored API's method is POST
    const result = await executeAttempt(
      scope,
      tool,
      { phone: "1" },
      session,
      randomUUID(),
    );
    expect(result).toMatchObject({
      ok: false,
      error: expect.stringContaining("no longer uses GET"),
    });
  });

  test("preserves the Custom API result and records the claim", async () => {
    const scope = await newScope();
    const { tool, session } = await graph(scope, customTool);

    const result = await executeAttempt(
      scope,
      tool,
      { phone: "1" },
      session,
      randomUUID(),
    );

    expect(result).toEqual({
      executionId: expect.any(String),
      ok: true,
      status: 200,
      ms: 7,
      body: { status: "delivered" },
    });
    const [execution] = await withOrg(scope.organizationId, (tx) =>
      tx.select().from(integrationExecutions),
    );
    expect(execution).toMatchObject({
      provider: "custom_api",
      actionId: "execute",
      status: "success",
      durationMs: expect.any(Number),
    });
  });

  test("concurrent duplicates share one provider execution", async () => {
    const scope = await newScope();
    const { tool, session } = await graph(scope, customTool);
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.mocked(callEndpoint).mockImplementationOnce(async () => {
      await pending;
      return { ok: true, status: 201, ms: 11, body: { id: "one" } };
    });

    const attemptKey = randomUUID();
    const first = executeAttempt(
      scope,
      tool,
      { phone: "1" },
      session,
      attemptKey,
    );
    await vi.waitFor(() => expect(callEndpoint).toHaveBeenCalledTimes(1));
    const second = executeAttempt(
      scope,
      tool,
      { phone: "1" },
      session,
      attemptKey,
    );
    release();

    await expect(first).resolves.toEqual(await second);
    expect(callEndpoint).toHaveBeenCalledTimes(1);
    expect(
      await withOrg(scope.organizationId, (tx) =>
        tx.select().from(integrationExecutions),
      ),
    ).toHaveLength(1);
  });

  test("a completed attempt replays its bounded sanitized provider result", async () => {
    const scope = await newScope();
    const { tool, session } = await graph(scope, customTool);
    const attemptKey = randomUUID();
    vi.mocked(callEndpoint).mockResolvedValueOnce({
      ok: true,
      status: 200,
      ms: 7,
      body: {
        status: "delivered",
        authorization: "Bearer provider-secret",
        accessToken: "provider-access-token",
        refreshToken: "provider-refresh-token",
        clientSecret: "provider-client-secret",
        apiKey: "provider-api-key",
        receipt: "x".repeat(8000),
      },
    });

    const first = await executeAttempt(
      scope,
      tool,
      { phone: "1" },
      session,
      attemptKey,
    );
    const replay = await executeAttempt(
      scope,
      tool,
      { phone: "1" },
      session,
      attemptKey,
    );

    expect(replay).toEqual(first);
    expect(first).toMatchObject({
      ok: true,
      status: 200,
      body: {
        status: "delivered",
        authorization: "[REDACTED]",
        accessToken: "[REDACTED]",
        refreshToken: "[REDACTED]",
        clientSecret: "[REDACTED]",
        apiKey: "[REDACTED]",
      },
    });
    expect(JSON.stringify(first).length).toBeLessThanOrEqual(4096);
    expect(callEndpoint).toHaveBeenCalledTimes(1);
    const [execution] = await withOrg(scope.organizationId, (tx) =>
      tx.select().from(integrationExecutions),
    );
    expect({
      ...execution?.normalizedResult,
      executionId: execution?.id,
    }).toEqual(first);
  });

  test.each([
    ["timeout", { ok: false, ms: 10, error: "timeout" }],
    ["5xx response", { ok: false, status: 503, ms: 10, error: "busy" }],
  ])("a Custom API POST %s is not retryable", async (_, endpointResult) => {
    const scope = await newScope();
    const { tool, session } = await graph(scope, customTool);
    const attemptKey = randomUUID();
    vi.mocked(callEndpoint).mockResolvedValueOnce(endpointResult);

    const first = await executeAttempt(
      scope,
      tool,
      { phone: "1" },
      session,
      attemptKey,
    );
    const replay = await executeAttempt(
      scope,
      tool,
      { phone: "1" },
      session,
      attemptKey,
    );

    expect(first).toMatchObject({ ok: false, retryable: false });
    expect(replay).toEqual(first);
    expect(callEndpoint).toHaveBeenCalledTimes(1);
    const [execution] = await withOrg(scope.organizationId, (tx) =>
      tx.select().from(integrationExecutions),
    );
    expect(execution?.normalizedResult).toMatchObject({ retryable: false });
  });

  test("a new logical attempt runs the provider side effect again", async () => {
    const scope = await newScope();
    const { tool, session } = await graph(scope, customTool);

    await executeAttempt(scope, tool, { phone: "1" }, session, randomUUID());
    await executeAttempt(scope, tool, { phone: "1" }, session, randomUUID());

    expect(callEndpoint).toHaveBeenCalledTimes(2);
    expect(
      await withOrg(scope.organizationId, (tx) =>
        tx.select().from(integrationExecutions),
      ),
    ).toHaveLength(2);
  });

  test("an attempt key cannot be claimed by a different call session", async () => {
    const scope = await newScope();
    const { tool, session } = await graph(scope, customTool);
    const attemptKey = randomUUID();
    await executeAttempt(scope, tool, { phone: "1" }, session, attemptKey);
    const secondSession = { ...session, sid: randomUUID() };
    await withOrg(scope.organizationId, (tx) =>
      tx.insert(calls).values({
        id: secondSession.sid,
        organizationId: scope.organizationId,
        agentId: session.agent,
        versionId: session.version,
        mode: "voice",
      }),
    );

    const result = await executeAttempt(
      scope,
      tool,
      { phone: "1" },
      secondSession,
      attemptKey,
    );

    expect(result).toMatchObject({ ok: false, ms: 0 });
    expect(result.error).toMatch(/different session|already used/i);
    expect(callEndpoint).toHaveBeenCalledTimes(1);
  });

  test("a reused key must match the stored action binding as well as the payload hash", async () => {
    const scope = await newScope();
    const { tool, session, integration } = await graph(scope, customTool);
    const attemptKey = randomUUID();
    const canonical = `{"actionId":"execute","input":{"phone":"1"},"integrationId":"${integration.id}","toolId":"check_order"}`;
    await withOrg(scope.organizationId, (tx) =>
      tx.insert(integrationExecutions).values({
        organizationId: scope.organizationId,
        integrationId: integration.id,
        provider: "custom_api",
        actionId: "execute",
        actionVersion: "custom_api.execute.input.v0",
        agentId: session.agent,
        agentVersionId: session.version,
        callId: session.sid,
        idempotencyKey: attemptKey,
        payloadHash: createHash("sha256").update(canonical).digest("hex"),
        status: "success",
        completedAt: new Date(),
        normalizedResult: { ok: true, ms: 1 },
      }),
    );

    const result = await executeAttempt(
      scope,
      tool,
      { phone: "1" },
      session,
      attemptKey,
    );

    expect(result).toMatchObject({ ok: false, ms: 0 });
    expect(result.error).toMatch(/different session or tool/i);
    expect(callEndpoint).not.toHaveBeenCalled();
  });

  test("an arbitrary client attempt key is rejected before provider I/O", async () => {
    const scope = await newScope();
    const { tool, session } = await graph(scope, customTool);

    const result = await executeAttempt(
      scope,
      tool,
      { phone: "1" },
      session,
      "provider-url:attempt",
    );

    expect(result).toMatchObject({
      ok: false,
      error: expect.stringMatching(/attempt key is invalid/i),
    });
    expect(callEndpoint).not.toHaveBeenCalled();
    expect(
      await withOrg(scope.organizationId, (tx) =>
        tx.select().from(integrationExecutions),
      ),
    ).toHaveLength(0);
  });

  test("a reused key with another payload is rejected before provider I/O", async () => {
    const scope = await newScope();
    const { tool, session } = await graph(scope, customTool);

    const attemptKey = randomUUID();
    await executeAttempt(scope, tool, { phone: "1" }, session, attemptKey);
    const different = await executeAttempt(
      scope,
      tool,
      { phone: "2" },
      session,
      attemptKey,
    );

    expect(different).toMatchObject({ ok: false, ms: 0 });
    expect(different.error).toMatch(/different input/i);
    expect(callEndpoint).toHaveBeenCalledTimes(1);
  });

  test("a stale in-progress claim reconciles to unknown without replay", async () => {
    const scope = await newScope();
    const { tool, session, integration } = await graph(scope, customTool);
    const canonical = `{"actionId":"execute","input":{"phone":"1"},"integrationId":"${integration.id}","toolId":"check_order"}`;
    await withOrg(scope.organizationId, (tx) =>
      tx.insert(integrationExecutions).values({
        organizationId: scope.organizationId,
        integrationId: integration.id,
        provider: "custom_api",
        actionId: "execute",
        actionVersion: "custom_api.execute.input.v1",
        agentId: session.agent,
        agentVersionId: session.version,
        callId: session.sid,
        idempotencyKey: randomUUID(),
        payloadHash: createHash("sha256").update(canonical).digest("hex"),
        startedAt: new Date(Date.now() - 120_000),
      }),
    );

    const result = await executeAttempt(
      scope,
      tool,
      { phone: "1" },
      session,
      (
        await withOrg(scope.organizationId, (tx) =>
          tx.select().from(integrationExecutions),
        )
      )[0]!.idempotencyKey,
    );

    expect(result).toMatchObject({
      ok: false,
      error: expect.stringMatching(/could not be confirmed/i),
    });
    expect(callEndpoint).not.toHaveBeenCalled();
    const [execution] = await withOrg(scope.organizationId, (tx) =>
      tx.select().from(integrationExecutions),
    );
    expect(execution).toMatchObject({
      status: "unknown",
      diagnosticCode: "claim_timed_out",
    });
  });

  test("a waiter deadline does not overwrite an active claim's eventual result", async () => {
    const scope = await newScope();
    const { tool, session, integration } = await graph(scope, customTool);
    const attemptKey = randomUUID();
    const canonical = `{"actionId":"execute","input":{"phone":"1"},"integrationId":"${integration.id}","toolId":"check_order"}`;
    const [claim] = await withOrg(scope.organizationId, (tx) =>
      tx
        .insert(integrationExecutions)
        .values({
          organizationId: scope.organizationId,
          integrationId: integration.id,
          provider: "custom_api",
          actionId: "execute",
          actionVersion: "custom_api.execute.input.v1",
          agentId: session.agent,
          agentVersionId: session.version,
          callId: session.sid,
          idempotencyKey: attemptKey,
          payloadHash: createHash("sha256").update(canonical).digest("hex"),
        })
        .returning(),
    );
    const started = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now: started });

    try {
      const duplicate = executeAttempt(
        scope,
        tool,
        { phone: "1" },
        session,
        attemptKey,
      );
      await new Promise((resolve) => setTimeout(resolve, 50));
      vi.setSystemTime(started + 20_001);

      await expect(duplicate).resolves.toMatchObject({
        ok: false,
        retryable: false,
      });
      const [stillActive] = await withOrg(scope.organizationId, (tx) =>
        tx
          .select()
          .from(integrationExecutions)
          .where(eq(integrationExecutions.id, claim!.id)),
      );
      expect(stillActive?.status).toBe("in_progress");

      const [finished] = await withOrg(scope.organizationId, (tx) =>
        tx
          .update(integrationExecutions)
          .set({
            status: "success",
            completedAt: new Date(),
            normalizedResult: {
              ok: true,
              ms: 20_001,
              status: 200,
              body: { id: "original-result" },
            },
          })
          .where(
            and(
              eq(integrationExecutions.id, claim!.id),
              eq(integrationExecutions.status, "in_progress"),
            ),
          )
          .returning(),
      );
      expect(finished?.normalizedResult).toMatchObject({
        ok: true,
        body: { id: "original-result" },
      });
      expect(callEndpoint).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  test("a lost finish update returns an explicit non-retryable unknown", async () => {
    const scope = await newScope();
    const { tool, session } = await graph(scope, customTool);
    vi.mocked(callEndpoint).mockImplementationOnce(async () => {
      await withOrg(scope.organizationId, (tx) =>
        tx.delete(integrationExecutions),
      );
      return { ok: true, status: 200, ms: 7, body: { status: "delivered" } };
    });

    const result = await executeAttempt(
      scope,
      tool,
      { phone: "1" },
      session,
      randomUUID(),
    );

    expect(result).toMatchObject({
      ok: false,
      retryable: false,
      error: expect.stringMatching(
        /could not be recorded|could not be confirmed/i,
      ),
    });
  });

  test.each([
    [
      "google calendar event",
      "google_calendar",
      "create_event",
      {
        calendarId: "primary",
        summary: "Consultation",
        attendeeEmail: "caller@example.com",
        startAt: "2026-12-02T10:00:00+05:30",
        endAt: "2026-12-02T10:30:00+05:30",
        timeZone: "Asia/Kolkata",
      },
      executeGoogleCalendarAction,
    ],
    [
      "google sheets lead",
      "google_sheets",
      "append_lead",
      {
        spreadsheetId: "sheet-1",
        sheetName: "Leads",
        lead: { lastName: "Rao" },
      },
      executeGoogleSheetsAction,
    ],
    [
      "zoho lead",
      "zoho_crm",
      "create_lead",
      {
        lead: { lastName: "Rao" },
      },
      createZohoCrmLead,
    ],
  ] as const)(
    "dispatches the trusted %s adapter and validates its output",
    async (_name, provider, actionId, input, adapter) => {
      const scope = await newScope();
      const { tool, session } = await graph(
        scope,
        {
          ...customTool,
          action_id: actionId,
          connection_required: true,
          confirmation_mode: "none",
          idempotency_mode: "application_key",
        },
        {
          provider,
          scopes:
            provider === "google_calendar"
              ? ["https://www.googleapis.com/auth/calendar.events"]
              : provider === "google_sheets"
                ? ["https://www.googleapis.com/auth/spreadsheets"]
                : ["ZohoCRM.modules.leads.CREATE"],
          settings:
            provider === "google_calendar"
              ? { calendarId: "primary" }
              : provider === "google_sheets"
                ? {
                    spreadsheetId: "sheet-1",
                    sheetName: "Leads",
                  }
                : { region: "in", apiDomain: "https://www.zohoapis.in" },
        },
      );

      const result = await executeAttempt(
        scope,
        tool,
        input,
        session,
        randomUUID(),
      );

      expect(result.ok).toBe(true);
      expect(result.ms).toBeGreaterThanOrEqual(0);
      expect(adapter).toHaveBeenCalledTimes(1);
      expect(callEndpoint).not.toHaveBeenCalled();
    },
  );

  test("disabled grants and stale connections reject before provider I/O", async () => {
    for (const state of ["disabled", "stale"] as const) {
      const scope = await newScope();
      const { tool, session, integration } = await graph(
        scope,
        {
          ...customTool,
          action_id: "create_lead",
          connection_required: true,
          confirmation_mode: "none",
          idempotency_mode: "application_key",
        },
        {
          provider: "zoho_crm",
          scopes: ["ZohoCRM.modules.leads.CREATE"],
          settings: { region: "in", apiDomain: "https://www.zohoapis.in" },
        },
      );
      await withOrg(scope.organizationId, async (tx) => {
        if (state === "disabled")
          await tx
            .update(agentActionGrants)
            .set({
              enabled: false,
              revokedAt: new Date(),
              revocationReason: "disabled",
            })
            .where(eq(agentActionGrants.integrationId, integration.id));
        else
          await tx
            .update(integrations)
            .set({ connectionStatus: "needs_reconnect" })
            .where(eq(integrations.id, integration.id));
      });

      expect(
        await executeAttempt(
          scope,
          tool,
          { lead: { lastName: "Rao" } },
          session,
          randomUUID(),
        ),
      ).toMatchObject({ ok: false, ms: 0 });
    }
    expect(createZohoCrmLead).not.toHaveBeenCalled();
  });

  test.each(["connection", "credential", "scope", "grant"] as const)(
    "native idempotency replay rechecks current %s authorization",
    async (changedAuthorization) => {
      const scope = await newScope();
      const { tool, session, integration } = await graph(
        scope,
        {
          ...customTool,
          action_id: "create_lead",
          connection_required: true,
          confirmation_mode: "none",
          idempotency_mode: "application_key",
        },
        {
          provider: "zoho_crm",
          scopes: ["ZohoCRM.modules.leads.CREATE"],
          settings: { region: "in", apiDomain: "https://www.zohoapis.in" },
        },
      );
      const attemptKey = randomUUID();
      const input = { lead: { lastName: "Rao" } };
      await expect(
        executeAttempt(scope, tool, input, session, attemptKey),
      ).resolves.toMatchObject({ ok: true });

      await withOrg(scope.organizationId, async (tx) => {
        if (changedAuthorization === "connection")
          await tx
            .update(integrations)
            .set({ connectionStatus: "needs_reconnect" })
            .where(eq(integrations.id, integration.id));
        else if (changedAuthorization === "credential")
          await tx
            .update(integrationCredentials)
            .set({ credentialState: "revoked" })
            .where(eq(integrationCredentials.integrationId, integration.id));
        else if (changedAuthorization === "scope")
          await tx
            .update(integrations)
            .set({ grantedScopes: [] })
            .where(eq(integrations.id, integration.id));
        else
          await tx
            .update(agentActionGrants)
            .set({
              enabled: false,
              revokedAt: new Date(),
              revocationReason: "disabled",
            })
            .where(eq(agentActionGrants.integrationId, integration.id));
      });

      await expect(
        executeAttempt(scope, tool, input, session, attemptKey),
      ).resolves.toMatchObject({ ok: false });
      expect(createZohoCrmLead).toHaveBeenCalledTimes(1);
    },
  );

  test("grant revocation does not wait for an in-flight provider call, which may finish", async () => {
    const scope = await newScope();
    const { tool, session, integration } = await graph(
      scope,
      {
        ...customTool,
        action_id: "create_lead",
        connection_required: true,
        confirmation_mode: "none",
        idempotency_mode: "application_key",
      },
      {
        provider: "zoho_crm",
        scopes: ["ZohoCRM.modules.leads.CREATE"],
        settings: { region: "in", apiDomain: "https://www.zohoapis.in" },
      },
    );
    let enterProvider!: () => void;
    let releaseProvider!: () => void;
    const providerEntered = new Promise<void>((resolve) => {
      enterProvider = resolve;
    });
    const providerPending = new Promise<void>((resolve) => {
      releaseProvider = resolve;
    });
    vi.mocked(createZohoCrmLead).mockImplementationOnce(async () => {
      enterProvider();
      await providerPending;
      return { kind: "crm_lead", leadId: "zoho-1" };
    });

    const attempt = executeAttempt(
      scope,
      tool,
      { lead: { lastName: "Rao" } },
      session,
      randomUUID(),
    );
    await providerEntered;

    // No lock or connection is held across the provider call (single-connection PGlite would hang here otherwise).
    await withOrg(scope.organizationId, (tx) =>
      tx
        .update(agentActionGrants)
        .set({
          enabled: false,
          revokedAt: new Date(),
          revocationReason: "disabled",
        })
        .where(eq(agentActionGrants.integrationId, integration.id)),
    );

    releaseProvider();
    await expect(attempt).resolves.toMatchObject({ ok: true });
  });

  test("draft native actions reject before provider I/O", async () => {
    const scope = await newScope();
    const { tool, session } = await graph(
      scope,
      {
        ...customTool,
        action_id: "create_lead",
        connection_required: true,
        confirmation_mode: "none",
        idempotency_mode: "application_key",
      },
      {
        provider: "zoho_crm",
        scopes: ["ZohoCRM.modules.leads.CREATE"],
        settings: { region: "in", apiDomain: "https://www.zohoapis.in" },
        approved: false,
      },
    );

    expect(
      await executeAttempt(
        scope,
        tool,
        { lead: { lastName: "Rao" } },
        session,
        randomUUID(),
      ),
    ).toMatchObject({ ok: false, ms: 0 });
    expect(createZohoCrmLead).not.toHaveBeenCalled();
  });

  test.each([
    ["changed stored hash", "hash"],
    ["changed canonical spec", "spec"],
  ] as const)(
    "native execution refuses an approved version with %s",
    async (_description, tamper) => {
      const scope = await newScope();
      const { tool, session } = await graph(
        scope,
        {
          ...customTool,
          action_id: "create_lead",
          connection_required: true,
          confirmation_mode: "none",
          idempotency_mode: "application_key",
        },
        {
          provider: "zoho_crm",
          scopes: ["ZohoCRM.modules.leads.CREATE"],
          settings: { region: "in", apiDomain: "https://www.zohoapis.in" },
          approvalCorruption: tamper,
        },
      );

      await expect(
        executeAttempt(
          scope,
          tool,
          { lead: { lastName: "Rao" } },
          session,
          randomUUID(),
        ),
      ).resolves.toMatchObject({ ok: false });
      expect(createZohoCrmLead).not.toHaveBeenCalled();
    },
  );

  test.each(["approver", "time"] as const)(
    "native approval integrity requires its %s metadata",
    (missingMetadata) => {
      const spec = gasSpec();
      const version = {
        state: "approved" as const,
        spec,
        specHash: hashSpec(spec),
        approvedBy: "user-1",
        approvedAt: new Date(),
      };

      expect(
        hasIntactApproval({
          ...version,
          ...(missingMetadata === "approver"
            ? { approvedBy: null }
            : { approvedAt: null }),
        }),
      ).toBe(false);
    },
  );

  test("static provider targets come from the connection and bind idempotency", async () => {
    const scope = await newScope();
    const { tool, session, integration } = await graph(
      scope,
      {
        ...customTool,
        action_id: "create_event",
        connection_required: true,
        confirmation_mode: "none",
        idempotency_mode: "application_key",
      },
      {
        provider: "google_calendar",
        scopes: ["https://www.googleapis.com/auth/calendar.events"],
        settings: { calendarId: "primary" },
      },
    );
    const attemptKey = randomUUID();
    const input = {
      calendarId: "attacker-calendar",
      summary: "Consultation",
      startAt: "2026-12-02T10:00:00+05:30",
      endAt: "2026-12-02T10:30:00+05:30",
      timeZone: "Asia/Kolkata",
    };

    expect(
      await executeAttempt(scope, tool, input, session, attemptKey),
    ).toMatchObject({ ok: true });
    expect(executeGoogleCalendarAction).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({ calendarId: "primary" }),
      }),
    );

    await withOrg(scope.organizationId, (tx) =>
      tx
        .update(integrations)
        .set({ connectionSettings: { calendarId: "other-calendar" } })
        .where(eq(integrations.id, integration.id)),
    );
    expect(
      await executeAttempt(scope, tool, input, session, attemptKey),
    ).toMatchObject({
      ok: false,
      error: expect.stringMatching(/different input/i),
    });
    expect(executeGoogleCalendarAction).toHaveBeenCalledTimes(1);
  });

  test("a refused booking reaches the model as text that carries the spoken alternatives", async () => {
    const scope = await newScope();
    const { tool, session } = await graph(
      scope,
      {
        ...customTool,
        action_id: "create_event",
        connection_required: true,
        confirmation_mode: "none",
        idempotency_mode: "application_key",
      },
      {
        provider: "google_calendar",
        scopes: ["https://www.googleapis.com/auth/calendar.events"],
        settings: { calendarId: "primary" },
      },
    );
    const message =
      "That time is already taken. Nothing was booked. Offer the caller one of these open times instead: Friday 4 December, 4:30 pm (startAt 2026-12-04T16:30:00).";
    vi.mocked(executeGoogleCalendarAction).mockResolvedValueOnce({
      ok: false,
      outcome: "failed",
      actionId: "create_event",
      error: { code: "slot_unavailable", message, retryable: false },
    });
    expect(
      await executeAttempt(
        scope,
        tool,
        {
          calendarId: "primary",
          summary: "Visit",
          startAt: "2026-12-04T10:00:00",
          timeZone: "Asia/Kolkata",
        },
        session,
        randomUUID(),
      ),
    ).toMatchObject({ ok: false, error: message });
  });

  test("a refused booking tells the voice runtime its short failure code, and a success has none", async () => {
    const scope = await newScope();
    const { tool, session } = await graph(
      scope,
      {
        ...customTool,
        action_id: "create_event",
        connection_required: true,
        confirmation_mode: "none",
        idempotency_mode: "application_key",
      },
      {
        provider: "google_calendar",
        scopes: ["https://www.googleapis.com/auth/calendar.events"],
        settings: { calendarId: "primary" },
      },
    );
    const input = {
      calendarId: "primary",
      summary: "Visit",
      startAt: "2026-12-04T10:00:00",
      timeZone: "Asia/Kolkata",
    };
    vi.mocked(executeGoogleCalendarAction).mockResolvedValueOnce({
      ok: false,
      outcome: "failed",
      actionId: "create_event",
      error: {
        code: "slot_unavailable",
        message: "Taken. Nothing was booked.",
        retryable: false,
      },
    });
    expect(await runTool(session, tool.id, input, randomUUID())).toMatchObject({
      ok: false,
      code: "slot_unavailable",
    });
    vi.mocked(executeGoogleCalendarAction).mockResolvedValueOnce({
      ok: true,
      outcome: "completed",
      actionId: "create_event",
      result: {
        kind: "calendar_event",
        eventId: "e1",
        calendarId: "primary",
        timeZone: "Asia/Kolkata",
        startAt: "2026-12-04T10:00:00",
        endAt: "2026-12-04T10:30:00",
      },
      reference: {
        provider: "google_calendar",
        resourceType: "event",
        resourceId: "e1",
        calendarId: "primary",
      },
    } as never);
    const done = await runTool(session, tool.id, input, randomUUID());
    expect(done.ok).toBe(true);
    expect((done as { code?: string }).code).toBeUndefined();
  });

  test("Google Sheets targets come from the connection and bind idempotency", async () => {
    const scope = await newScope();
    const { tool, session, integration } = await graph(
      scope,
      {
        ...customTool,
        action_id: "append_lead",
        connection_required: true,
        confirmation_mode: "none",
        idempotency_mode: "application_key",
      },
      {
        provider: "google_sheets",
        scopes: ["https://www.googleapis.com/auth/spreadsheets"],
        settings: { spreadsheetId: "sheet-1", sheetName: "Leads" },
      },
    );
    const attemptKey = randomUUID();
    const input = {
      spreadsheetId: "attacker-sheet",
      sheetName: "attacker-tab",
      lead: { lastName: "Rao" },
    };

    expect(
      await executeAttempt(scope, tool, input, session, attemptKey),
    ).toMatchObject({ ok: true });
    expect(executeGoogleSheetsAction).toHaveBeenCalledWith(
      scope,
      integration.id,
      "append_lead",
      expect.objectContaining({
        spreadsheetId: "sheet-1",
        sheetName: "Leads",
      }),
      expect.any(Object),
    );

    await withOrg(scope.organizationId, (tx) =>
      tx
        .update(integrations)
        .set({
          connectionSettings: {
            spreadsheetId: "sheet-2",
            sheetName: "New Leads",
          },
        })
        .where(eq(integrations.id, integration.id)),
    );
    await expect(
      executeAttempt(scope, tool, input, session, attemptKey),
    ).resolves.toMatchObject({
      ok: false,
      error: expect.stringMatching(/different input/i),
    });
    expect(executeGoogleSheetsAction).toHaveBeenCalledTimes(1);
  });

  test.each([
    ["range", "Leads!A:F"],
    ["columnMapping", '{"lastName":"C"}'],
  ] as const)(
    "a Sheets settings change to %s rejects a same-key retry",
    async (changedSetting, changedValue) => {
      const scope = await newScope();
      const { tool, session, integration } = await graph(
        scope,
        {
          ...customTool,
          action_id: "append_lead",
          connection_required: true,
          confirmation_mode: "none",
          idempotency_mode: "application_key",
        },
        {
          provider: "google_sheets",
          scopes: ["https://www.googleapis.com/auth/spreadsheets"],
          settings: {
            spreadsheetId: "sheet-1",
            sheetName: "Leads",
            range: "Leads!A:G",
            columnMapping: '{"lastName":"B"}',
          },
        },
      );
      const attemptKey = randomUUID();
      const input = {
        spreadsheetId: "sheet-1",
        sheetName: "Leads",
        lead: { lastName: "Rao" },
      };

      await expect(
        executeAttempt(scope, tool, input, session, attemptKey),
      ).resolves.toMatchObject({ ok: true });

      const [, , , dispatchedInput] = vi.mocked(executeGoogleSheetsAction).mock
        .calls[0]!;
      expect(dispatchedInput).not.toHaveProperty("range");
      expect(dispatchedInput).not.toHaveProperty("columnMapping");

      await withOrg(scope.organizationId, (tx) =>
        tx
          .update(integrations)
          .set({
            connectionSettings: {
              spreadsheetId: "sheet-1",
              sheetName: "Leads",
              range: "Leads!A:G",
              columnMapping: '{"lastName":"B"}',
              [changedSetting]: changedValue,
            },
          })
          .where(eq(integrations.id, integration.id)),
      );

      await expect(
        executeAttempt(scope, tool, input, session, attemptKey),
      ).resolves.toMatchObject({
        ok: false,
        error: expect.stringMatching(/different input/i),
      });
      expect(executeGoogleSheetsAction).toHaveBeenCalledTimes(1);
    },
  );

  test("a Zoho target change rejects a same-key retry", async () => {
    const scope = await newScope();
    const { tool, session, integration } = await graph(
      scope,
      {
        ...customTool,
        action_id: "create_lead",
        connection_required: true,
        confirmation_mode: "none",
        idempotency_mode: "application_key",
      },
      {
        provider: "zoho_crm",
        scopes: ["ZohoCRM.modules.leads.CREATE"],
        settings: { region: "in", apiDomain: "https://www.zohoapis.in" },
      },
    );
    const attemptKey = randomUUID();
    const input = { lead: { lastName: "Rao" } };

    await expect(
      executeAttempt(scope, tool, input, session, attemptKey),
    ).resolves.toMatchObject({ ok: true });

    await withOrg(scope.organizationId, (tx) =>
      tx
        .update(integrations)
        .set({
          connectionSettings: {
            region: "us",
            apiDomain: "https://www.zohoapis.com",
          },
        })
        .where(eq(integrations.id, integration.id)),
    );

    await expect(
      executeAttempt(scope, tool, input, session, attemptKey),
    ).resolves.toMatchObject({
      ok: false,
      error: expect.stringMatching(/different input/i),
    });
    expect(createZohoCrmLead).toHaveBeenCalledTimes(1);
  });

  test("forged and cross-tenant execution identity is refused", async () => {
    const scope = await newScope();
    const other = await newScope();
    const { tool, session } = await graph(scope, customTool);

    expect(
      await executeAttempt(
        scope,
        { ...tool, id: "forged_tool" },
        { phone: "1" },
        session,
        randomUUID(),
      ),
    ).toMatchObject({ ok: false, ms: 0 });
    expect(
      await executeAttempt(
        other,
        tool,
        { phone: "1" },
        { ...session, org: other.organizationId },
        randomUUID(),
      ),
    ).toMatchObject({ ok: false, ms: 0 });
    expect(callEndpoint).not.toHaveBeenCalled();
  });

  test("credential and scope failures are rejected without dispatch", async () => {
    for (const failure of ["credential", "scope"] as const) {
      const scope = await newScope();
      const { tool, session, integration } = await graph(
        scope,
        {
          ...customTool,
          action_id: "create_lead",
          connection_required: true,
          confirmation_mode: "none",
          idempotency_mode: "application_key",
        },
        {
          provider: "zoho_crm",
          scopes: ["ZohoCRM.modules.leads.CREATE"],
          settings: { region: "in", apiDomain: "https://www.zohoapis.in" },
        },
      );
      await withOrg(scope.organizationId, async (tx) => {
        if (failure === "credential")
          await tx
            .update(integrationCredentials)
            .set({ credentialState: "revoked" })
            .where(eq(integrationCredentials.integrationId, integration.id));
        else
          await tx
            .update(integrations)
            .set({ grantedScopes: [] })
            .where(eq(integrations.id, integration.id));
      });
      await expect(
        executeAttempt(
          scope,
          tool,
          { lead: { lastName: "Rao" } },
          session,
          randomUUID(),
        ),
      ).resolves.toMatchObject({ ok: false, ms: 0 });
    }
    expect(createZohoCrmLead).not.toHaveBeenCalled();
  });

  test.each(["connection", "credential", "scope", "target"] as const)(
    "native dispatch revalidates a changed %s before provider I/O",
    async (changedState) => {
      const scope = await newScope();
      const { session, integration } = await graph(
        scope,
        {
          ...customTool,
          action_id: "create_lead",
          connection_required: true,
          confirmation_mode: "none",
          idempotency_mode: "application_key",
        },
        {
          provider: "zoho_crm",
          scopes: ["ZohoCRM.modules.leads.CREATE"],
          settings: { region: "in", apiDomain: "https://www.zohoapis.in" },
        },
      );
      const trustedConfiguration = {
        region: integration.connectionSettings.region,
        accountsDomain: integration.connectionSettings.accountsDomain,
        apiDomain: integration.connectionSettings.apiDomain,
      };
      await withOrg(scope.organizationId, async (tx) => {
        if (changedState === "connection")
          await tx
            .update(integrations)
            .set({ connectionStatus: "needs_reconnect" })
            .where(eq(integrations.id, integration.id));
        else if (changedState === "credential")
          await tx
            .update(integrationCredentials)
            .set({ credentialState: "revoked" })
            .where(eq(integrationCredentials.integrationId, integration.id));
        else if (changedState === "scope")
          await tx
            .update(integrations)
            .set({ grantedScopes: [] })
            .where(eq(integrations.id, integration.id));
        else
          await tx
            .update(integrations)
            .set({
              connectionSettings: {
                region: "us",
                apiDomain: "https://www.zohoapis.com",
              },
            })
            .where(eq(integrations.id, integration.id));
      });

      const intent = {
        provider: "zoho_crm",
        actionId: "create_lead",
        actionVersion: "zoho_crm.create_lead.input.v1",
        idempotencyKey: randomUUID(),
        payloadHash: "0".repeat(64),
        integrationId: integration.id,
        input: { lead: { lastName: "Rao" } },
        trustedConfiguration,
      } as Parameters<typeof dispatchWithGrantLock>[2];
      const result = await dispatchWithGrantLock(
        scope,
        session,
        intent,
        async () => ({ ok: true, ms: 0 }),
      );

      expect(result).toMatchObject({
        status: "rejected",
        result: { ok: false, ms: 0 },
      });
      expect(createZohoCrmLead).not.toHaveBeenCalled();
    },
  );

  test("an ambiguous native write is unknown and never replayed", async () => {
    const scope = await newScope();
    const { tool, session } = await graph(
      scope,
      {
        ...customTool,
        action_id: "append_lead",
        connection_required: true,
        confirmation_mode: "none",
        idempotency_mode: "application_key",
      },
      {
        provider: "google_sheets",
        scopes: ["https://www.googleapis.com/auth/spreadsheets"],
        settings: { spreadsheetId: "sheet-1", sheetName: "Leads" },
      },
    );
    vi.mocked(executeGoogleSheetsAction).mockRejectedValueOnce(
      Object.assign(new Error("bounded timeout"), {
        code: "write_unknown",
        outcomeUnknown: true,
      }),
    );

    const attemptKey = randomUUID();
    const first = await executeAttempt(
      scope,
      tool,
      {
        spreadsheetId: "sheet-1",
        sheetName: "Leads",
        lead: { lastName: "Rao" },
      },
      session,
      attemptKey,
    );
    const replay = await executeAttempt(
      scope,
      tool,
      {
        spreadsheetId: "sheet-1",
        sheetName: "Leads",
        lead: { lastName: "Rao" },
      },
      session,
      attemptKey,
    );

    expect(first).toMatchObject({ ok: false });
    expect(replay).toEqual(first);
    expect(executeGoogleSheetsAction).toHaveBeenCalledTimes(1);
    const [execution] = await withOrg(scope.organizationId, (tx) =>
      tx
        .select()
        .from(integrationExecutions)
        .where(
          and(
            eq(integrationExecutions.agentId, session.agent),
            eq(integrationExecutions.actionId, "append_lead"),
          ),
        ),
    );
    expect(execution?.status).toBe("unknown");
  });

  test("invalid native output is rejected as unknown after a write", async () => {
    const scope = await newScope();
    const { tool, session } = await graph(
      scope,
      {
        ...customTool,
        action_id: "create_lead",
        connection_required: true,
        confirmation_mode: "none",
        idempotency_mode: "application_key",
      },
      {
        provider: "zoho_crm",
        scopes: ["ZohoCRM.modules.leads.CREATE"],
        settings: { region: "in", apiDomain: "https://www.zohoapis.in" },
      },
    );
    vi.mocked(createZohoCrmLead).mockResolvedValueOnce({
      kind: "crm_lead",
      leadId: "",
    });

    const result = await executeAttempt(
      scope,
      tool,
      { lead: { lastName: "Rao" } },
      session,
      randomUUID(),
    );

    expect(result).toMatchObject({
      ok: false,
      error: expect.stringMatching(/invalid action result/i),
    });
    const [execution] = await withOrg(scope.organizationId, (tx) =>
      tx.select().from(integrationExecutions),
    );
    expect(execution).toMatchObject({
      status: "unknown",
      diagnosticCode: "invalid_provider_result",
      providerReference: null,
    });
  });
});

describe("rehearsing native actions on the draft", () => {
  const listEvents = (): Tool => ({
    ...customTool,
    id: "native_google_calendar_list_events",
    name: "Retrieve appointments",
    action_id: "list_events",
    connection_required: true,
    confirmation_mode: "none",
    idempotency_mode: "safe_read",
  });
  const draft = (scope: OrgScope, options: Parameters<typeof graph>[2] = {}) =>
    graph(scope, listEvents(), {
      provider: "google_calendar",
      scopes: ["https://www.googleapis.com/auth/calendar.events"],
      settings: { calendarId: "primary" },
      approved: false,
      grant: false,
      ...options,
    });
  const input = {
    startAt: "2026-12-02T00:00:00Z",
    endAt: "2026-12-31T23:59:59Z",
    timeZone: "Asia/Kolkata",
  };

  beforeEach(() => vi.stubEnv("RUNTIME_SECRET", "r".repeat(40)));

  test("an owner's rehearsal runs the draft's action as the tester, not as any phone caller", async () => {
    const scope = await newScope();
    const { tool, session } = await draft(scope);
    vi.mocked(executeGoogleCalendarAction).mockResolvedValueOnce({
      ok: true,
      outcome: "completed",
      actionId: "list_events",
      result: { kind: "calendar_events", timeZone: "Asia/Kolkata", events: [] },
      reference: {
        provider: "google_calendar",
        resourceType: "freebusy",
        calendarId: "primary",
      },
    });
    const result = await executeAttempt(
      scope,
      tool,
      input,
      { ...session, rehearse: true },
      randomUUID(),
    );
    expect(result).toMatchObject({ ok: true });
    expect(executeGoogleCalendarAction).toHaveBeenCalledWith(
      expect.objectContaining({
        callerKey: rehearsalKey(scope.organizationId, scope.userId),
      }),
    );
  });

  test("without the signed rehearsal flag, a draft (the phone's case) is refused in plain words", async () => {
    const scope = await newScope();
    const { tool, session } = await draft(scope);
    for (const s of [
      session,
      { ...session, channel: "phone" as const, call: session.sid },
    ]) {
      const result = await executeAttempt(scope, tool, input, s, randomUUID());
      expect(result).toMatchObject({
        ok: false,
        error: expect.stringMatching(/only runs on the approved agent/i),
      });
    }
    expect(executeGoogleCalendarAction).not.toHaveBeenCalled();
  });

  test("a member's rehearsal is refused even with the flag, and so is an owner demoted since", async () => {
    const scope = await newScope();
    const { tool, session } = await draft(scope);
    await db
      .update(members)
      .set({ role: "member" })
      .where(eq(members.userId, scope.userId));
    const result = await executeAttempt(
      { ...scope, role: "member" },
      tool,
      input,
      { ...session, rehearse: true },
      randomUUID(),
    );
    expect(result).toMatchObject({
      ok: false,
      error: expect.stringMatching(/only runs on the approved agent/i),
    });
    expect(executeGoogleCalendarAction).not.toHaveBeenCalled();
  });

  test("a rehearsal still needs a connected service and the tool exactly as in the draft", async () => {
    const scope = await newScope();
    const { tool, session, integration } = await draft(scope);
    await withOrg(scope.organizationId, (tx) =>
      tx
        .update(integrations)
        .set({ connectionStatus: "disconnected" })
        .where(eq(integrations.id, integration.id)),
    );
    const stopped = await executeAttempt(
      scope,
      tool,
      input,
      { ...session, rehearse: true },
      randomUUID(),
    );
    expect(stopped.ok).toBe(false);
    const foreign = await executeAttempt(
      scope,
      { ...tool, name: "Something else" },
      input,
      { ...session, rehearse: true },
      randomUUID(),
    );
    expect(foreign).toMatchObject({
      ok: false,
      error: expect.stringMatching(/signed agent version/i),
    });
    expect(executeGoogleCalendarAction).not.toHaveBeenCalled();
  });

  const cancelTool = (): Tool => ({
    ...customTool,
    id: "native_google_calendar_cancel_event",
    name: "Cancel appointment",
    action_id: "cancel_event",
    connection_required: true,
    confirmation_mode: "caller_confirmation",
    idempotency_mode: "application_key",
  });

  test("a rehearsed change still needs the caller's confirmation before anything is called", async () => {
    const scope = await newScope();
    const { tool, session } = await graph(scope, cancelTool(), {
      provider: "google_calendar",
      scopes: ["https://www.googleapis.com/auth/calendar.events"],
      settings: { calendarId: "primary" },
      approved: false,
      grant: false,
    });
    vi.mocked(executeGoogleCalendarAction).mockResolvedValueOnce({
      ok: true,
      outcome: "completed",
      actionId: "cancel_event",
      result: {
        kind: "calendar_event_cancelled",
        eventId: "event-1",
        calendarId: "primary",
      },
      reference: {
        provider: "google_calendar",
        resourceType: "event",
        resourceId: "event-1",
        calendarId: "primary",
      },
    });
    const rehearsal = { ...session, rehearse: true as const };
    const cancel = { eventId: "event-1" };
    const key = randomUUID();

    const asked = await runTool(rehearsal, tool.id, cancel, key);
    expect(asked).toMatchObject({ ok: false, needs_confirmation: true });
    expect(
      await runTool(rehearsal, tool.id, cancel, key, "1.forged"),
    ).toMatchObject({ needs_confirmation: true });
    expect(executeGoogleCalendarAction).not.toHaveBeenCalled();

    const done = await runTool(
      rehearsal,
      tool.id,
      cancel,
      key,
      (asked as { proposal_id: string }).proposal_id,
    );
    expect(done).toMatchObject({ ok: true });
    expect(executeGoogleCalendarAction).toHaveBeenCalledTimes(1);
  });

  test("an action that was never connected is refused at call time, before any provider I/O", async () => {
    const scope = await newScope();
    const { tool, session } = await draft(scope);
    const result = await executeAttempt(
      scope,
      { ...tool, integration_id: null },
      input,
      session,
      randomUUID(),
    );
    expect(result).toMatchObject({
      ok: false,
      error: expect.stringMatching(/isn't connected to an integration/i),
    });
    expect(executeGoogleCalendarAction).not.toHaveBeenCalled();
  });

  test("a draft tool pointing at another workspace's integration is refused", async () => {
    const scope = await newScope();
    const { tool, session } = await draft(scope);
    const other = await draft(await newScope());
    const foreignTool = { ...tool, integration_id: other.integration.id };
    await withOrg(scope.organizationId, async (tx) => {
      const stored = gasSpec();
      stored.tools = [foreignTool];
      await tx
        .update(agentVersions)
        .set({ spec: stored })
        .where(eq(agentVersions.id, session.version));
    });
    const result = await executeAttempt(
      scope,
      foreignTool,
      input,
      { ...session, rehearse: true },
      randomUUID(),
    );
    expect(result).toMatchObject({
      ok: false,
      error: expect.stringMatching(/doesn't exist/i),
    });
    expect(executeGoogleCalendarAction).not.toHaveBeenCalled();
  });

  test("a rehearsal is refused when the connection lacks the required permission", async () => {
    const scope = await newScope();
    const { tool, session } = await draft(scope, { scopes: [] });
    const result = await executeAttempt(
      scope,
      tool,
      input,
      { ...session, rehearse: true },
      randomUUID(),
    );
    expect(result).toMatchObject({
      ok: false,
      error: expect.stringMatching(/missing a required permission/i),
    });
    expect(executeGoogleCalendarAction).not.toHaveBeenCalled();
  });

  test("a rehearsal token on a version that is no longer a draft needs its approval intact", async () => {
    const scope = await newScope();
    const { tool, session } = await draft(scope, {
      approved: true,
      approvalCorruption: "hash",
    });
    const result = await executeAttempt(
      scope,
      tool,
      input,
      { ...session, rehearse: true },
      randomUUID(),
    );
    expect(result).toMatchObject({
      ok: false,
      error: expect.stringMatching(/only runs on the approved agent/i),
    });
    expect(executeGoogleCalendarAction).not.toHaveBeenCalled();
  });

  test("a tester removed from the workspace mid-session is refused", async () => {
    const scope = await newScope();
    const { tool, session } = await draft(scope);
    await db.delete(members).where(eq(members.userId, scope.userId));
    const result = await executeAttempt(
      scope,
      tool,
      input,
      { ...session, rehearse: true },
      randomUUID(),
    );
    expect(result).toMatchObject({
      ok: false,
      error: expect.stringMatching(/only runs on the approved agent/i),
    });
    expect(executeGoogleCalendarAction).not.toHaveBeenCalled();
  });
});

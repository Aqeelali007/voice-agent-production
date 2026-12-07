import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import type { AgentSpec } from "@voice/agent-config";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { db } from "@/db";
import {
  agentActionGrants,
  agents,
  agentVersions,
  auditLogs,
  integrationCredentials,
  integrations,
  users,
} from "@/db/schema";
import {
  archiveAgent,
  createAgent,
  getAgent,
  restoreVersion,
  saveDraftWorkflow,
} from "@/server/agents/agents";
import { approveAgent, reviewDraft, specHash } from "@/server/agents/approval";
import {
  activateAgent,
  checkAgentHealth,
  deactivateAgent,
  deployVersion,
} from "@/server/agents/deployments";
import { connectTools } from "@/server/agents/tools";
import {
  deleteIntegration,
  saveIntegration,
} from "@/server/integrations/integrations";
import { startingOrganization } from "@/server/organizations";
import { readSessionToken } from "@/server/runtime/session";
import { type OrgScope, withOrg } from "@/server/tenancy";

// The voice runtime's GET /health is simulated with a stubbed fetch: no request leaves the test.

const RUNTIME = "http://localhost:7999";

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

/**
 * The gas agent ready for review: tools connected. Each part can be left unready.
 */
async function reviewedAgent({ connected = true, brokenFlow = false } = {}) {
  const [user] = await db
    .insert(users)
    .values({ name: "Owner", email: `${randomUUID()}@example.com` })
    .returning({ id: users.id });
  const scope: OrgScope = {
    userId: user!.id,
    ...(await startingOrganization(user!.id)),
  };
  const agentId = await createAgent(scope);
  const spec = gasSpec();
  if (brokenFlow)
    spec.workflow.edges = spec.workflow.edges.filter((e) => e.id !== "e_start");
  const versionId = await withOrg(scope.organizationId, async (tx) => {
    const [agent] = await tx
      .update(agents)
      .set({ status: brokenFlow ? "CONFIGURING" : "READY_FOR_REVIEW" })
      .where(eq(agents.id, agentId))
      .returning();
    await tx
      .update(agentVersions)
      .set({ spec })
      .where(eq(agentVersions.id, agent!.draftVersionId!));
    return agent!.draftVersionId!;
  });
  const orders = await saveIntegration(scope, undefined, {
    name: "Orders",
    method: "GET",
    url: "https://orders.example.in/api",
    auth: "none",
  });
  if (!("id" in orders)) throw new Error(orders.error);
  const tools = spec.tools.slice(connected ? 0 : 1).map((t) => t.id);
  await connectTools(
    scope,
    agentId,
    Object.fromEntries(tools.map((tool) => [tool, orders.id])),
  );
  const draft = (await getAgent(scope, agentId))!.spec!;
  return { scope, agentId, versionId, spec: draft };
}

async function nativeReviewedAgent({
  settings = { calendarId: "primary" },
  scopes = ["https://www.googleapis.com/auth/calendar.events.freebusy"],
  credentialState = "ready",
  omitCallerField,
  sheets = false,
  detached = false,
}: {
  settings?: Record<string, string | number | boolean | null>;
  scopes?: string[];
  credentialState?: "ready" | "revoked" | "expired" | "invalid";
  omitCallerField?: "endAt";
  sheets?: boolean;
  detached?: boolean; // no workflow step runs the tool: the agent just has it assigned
} = {}) {
  const reviewed = await reviewedAgent();
  const spec = structuredClone(reviewed.spec);
  const sourceTool = spec.tools[0]!;
  const required = ["startAt", "endAt", "timeZone"].filter(
    (field) => field !== omitCallerField,
  );
  spec.tools[0] = {
    ...sourceTool,
    action_id: "check_availability",
    connection_required: true,
    trigger_guidance: "Use only when the caller asks for availability.",
    confirmation_mode: "none",
    idempotency_mode: "safe_read",
    risk: "low",
    input_schema: {
      type: "object",
      properties: {
        startAt: { type: "string" },
        endAt: { type: "string" },
        timeZone: { type: "string" },
      },
      required,
    },
    ...(sheets && {
      action_id: "append_lead",
      idempotency_mode: "application_key",
      risk: "medium",
    }),
  };
  await withOrg(reviewed.scope.organizationId, async (tx) => {
    const [integration] = await tx
      .insert(integrations)
      .values({
        organizationId: reviewed.scope.organizationId,
        name: "Calendar",
        provider: sheets ? "google_sheets" : "google_calendar",
        connectionStatus: "connected",
        providerAccountId: "account-123",
        connectionSettings: settings,
        grantedScopes: scopes,
        method: "POST",
        url: `https://${randomUUID()}.example.test`,
        auth: "none",
        createdBy: reviewed.scope.userId,
      })
      .returning({ id: integrations.id });
    spec.tools[0] = { ...spec.tools[0]!, integration_id: integration!.id };
    if (detached)
      for (const node of spec.workflow.nodes)
        if (node.tool === spec.tools[0].id) {
          node.type = "knowledge_retrieval";
          delete node.tool;
        }
    await tx
      .update(agentVersions)
      .set({ spec })
      .where(eq(agentVersions.id, reviewed.versionId));
    await tx.insert(integrationCredentials).values({
      organizationId: reviewed.scope.organizationId,
      integrationId: integration!.id,
      secret: "not-decrypted-during-approval",
      credentialKind: "oauth_tokens",
      credentialState,
    });
  });
  return { ...reviewed, spec };
}

let fetchMock: ReturnType<typeof vi.fn>;
let health: () => Response | Promise<Response>;
beforeEach(() => {
  vi.stubEnv("RUNTIME_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv("RUNTIME_URL", RUNTIME);
  health = () => Response.json({ ok: true });
  fetchMock = vi.fn(async (url: string) => {
    if (url === `${RUNTIME}/health`) return health();
    throw new Error(`unexpected request to ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const state = async (scope: OrgScope, agentId: string) => {
  const found = await getAgent(scope, agentId);
  return { agent: found!.agent, version: found!.versions[0]! };
};

const warningsOf = async (scope: OrgScope, agentId: string) =>
  (await reviewDraft(scope, (await getAgent(scope, agentId))!))!.warnings.map(
    (w) => w.text,
  );

describe("approval", () => {
  test("approving freezes the checked draft, sets the agent up offline and records who approved it", async () => {
    const { scope, agentId, versionId, spec } = await reviewedAgent();

    expect(await approveAgent(scope, agentId)).toEqual({});

    const { agent, version } = await state(scope, agentId);
    expect(agent).toMatchObject({
      status: "OFFLINE",
      statusReason: null,
      deployedVersionId: versionId,
    });
    expect(version).toMatchObject({
      state: "approved",
      specHash: specHash(spec),
      approvedBy: scope.userId,
    });
    expect(version.approvedAt).toBeInstanceOf(Date);
    const log = await withOrg(scope.organizationId, (tx) =>
      tx.select().from(auditLogs).where(eq(auditLogs.action, "agent.approved")),
    );
    expect(log).toMatchObject([
      {
        actorId: scope.userId,
        targetId: agentId,
        data: { version: 1, specHash: specHash(spec) },
      },
    ]);
    // The runtime was asked about this version twice: before the freeze, and once it was set up.
    const calls = fetchMock.mock.calls as [string, { headers: Headers }][];
    const asked = calls.map(([url, { headers }]) => [
      url,
      readSessionToken(new Headers(headers).get("authorization")?.slice(7))
        ?.version,
    ]);
    expect(asked).toEqual([
      [`${RUNTIME}/health`, versionId],
      [`${RUNTIME}/health`, versionId],
    ]);

    expect(await approveAgent(scope, agentId)).toEqual({
      error: "Not approved: Version 1 is approved already.",
    });
  });

  test("approval is refused, and nothing changes, until every part is ready", async () => {
    const cases: [Parameters<typeof reviewedAgent>[0], string][] = [
      [{ brokenFlow: true }, "The call start must lead to exactly one step."],
    ];
    for (const [setup, problem] of cases) {
      const { scope, agentId } = await reviewedAgent(setup);
      const before = await state(scope, agentId);

      const { error } = await approveAgent(scope, agentId);

      expect(error).toContain(`Not approved: ${problem}`);
      expect(await state(scope, agentId)).toEqual(before);
    }
    expect(fetchMock).not.toHaveBeenCalled(); // the runtime is asked only once everything else is ready
  });

  test("an agent with an unconnected action is approved and goes live, with a heads-up note", async () => {
    const { scope, agentId } = await reviewedAgent({ connected: false });
    const warnings = await warningsOf(scope, agentId);
    expect(warnings).toEqual([
      "The agent can't use “Check delivery status” until it's connected; calls will say it couldn't do that.",
    ]);
    expect(
      (await reviewDraft(scope, (await getAgent(scope, agentId))!))?.problems,
    ).toEqual([]);

    expect(await approveAgent(scope, agentId)).toEqual({});
    expect((await state(scope, agentId)).version.state).toBe("approved");
    expect((await getAgent(scope, agentId))!.agent.status).toBe("OFFLINE");
    expect(
      await withOrg(scope.organizationId, (tx) =>
        tx.select().from(agentActionGrants),
      ),
    ).toEqual([]);
  });

  test.each([
    ["a native catalog action ID", { action_id: "create_event" }],
    ["connection-required metadata", { connection_required: true }],
    ["native confirmation metadata", { confirmation_mode: "none" }],
    ["native idempotency metadata", { idempotency_mode: "application_key" }],
    ["native risk metadata", { risk: "low" }],
  ] as const)(
    "Custom API approval rejects %s",
    async (_description, nativeMetadata) => {
      const { scope, agentId, versionId, spec } = await reviewedAgent();
      const customApiSpec = structuredClone(spec);
      customApiSpec.tools[0] = {
        ...customApiSpec.tools[0]!,
        ...nativeMetadata,
      };
      await withOrg(scope.organizationId, (tx) =>
        tx
          .update(agentVersions)
          .set({ spec: customApiSpec })
          .where(eq(agentVersions.id, versionId)),
      );

      expect((await warningsOf(scope, agentId)).join()).toMatch(
        /native action metadata.*Custom API/i,
      );
      expect(await approveAgent(scope, agentId)).toEqual({});
      expect(
        await withOrg(scope.organizationId, (tx) =>
          tx.select().from(agentActionGrants),
        ),
      ).toEqual([]);
    },
  );

  test.each([
    ["legacy Custom API tool", undefined],
    ['explicit action_id "execute"', "execute"],
    // The Tools page saves "when should the agent do this?" for Custom API tools too.
    ["trigger guidance only", "execute"],
  ] as const)("%s remains approvable", async (_description, actionId) => {
    const { scope, agentId, versionId, spec } = await reviewedAgent();
    if (actionId) {
      const customApiSpec = structuredClone(spec);
      customApiSpec.tools[0] = {
        ...customApiSpec.tools[0]!,
        action_id: actionId,
        ...(_description === "trigger guidance only"
          ? { trigger_guidance: "When the caller asks about an order." }
          : {}),
      };
      await withOrg(scope.organizationId, (tx) =>
        tx
          .update(agentVersions)
          .set({ spec: customApiSpec })
          .where(eq(agentVersions.id, versionId)),
      );
    }

    expect(await approveAgent(scope, agentId)).toEqual({});
    expect((await state(scope, agentId)).version.state).toBe("approved");
    expect(
      await withOrg(scope.organizationId, (tx) =>
        tx.select().from(agentActionGrants),
      ),
    ).toEqual([]);
  });

  test("an agent with an assigned native tool and no step that runs it is approved", async () => {
    const { scope, agentId } = await nativeReviewedAgent({ detached: true });
    expect(await approveAgent(scope, agentId)).toEqual({});
  });

  test("native approval persists a grant for the exact frozen version", async () => {
    const { scope, agentId, versionId } = await nativeReviewedAgent();

    expect(await approveAgent(scope, agentId)).toEqual({});

    const grants = await withOrg(scope.organizationId, (tx) =>
      tx.select().from(agentActionGrants),
    );
    expect(grants).toMatchObject([
      {
        agentId,
        agentVersionId: versionId,
        provider: "google_calendar",
        actionId: "check_availability",
        enabled: true,
        revokedAt: null,
      },
    ]);
  });

  test.each([
    [
      "a required static provider target",
      { settings: {} },
      /calendar.*configured/i,
    ],
    [
      "the required caller mapping",
      { omitCallerField: "endAt" as const },
      /input schema.*endAt/i,
    ],
    ["all catalog scopes", { scopes: [] }, /required permission/i],
    [
      "a ready provider credential",
      { credentialState: "revoked" as const },
      /credential|reconnect/i,
    ],
  ])(
    "native approval warns, approves and grants nothing without %s",
    async (_name, options, problem) => {
      const { scope, agentId } = await nativeReviewedAgent(options);

      expect((await warningsOf(scope, agentId)).join()).toMatch(problem);
      expect(await approveAgent(scope, agentId)).toEqual({});

      expect((await state(scope, agentId)).version.state).toBe("approved");
      const grants = await withOrg(scope.organizationId, (tx) =>
        tx.select().from(agentActionGrants),
      );
      expect(grants).toEqual([]);
    },
  );

  test("native Sheets approval warns about a column mapping without a required lead field", async () => {
    const sheet = (columnMapping: object) => ({
      sheets: true,
      scopes: ["https://www.googleapis.com/auth/spreadsheets"],
      settings: {
        spreadsheetId: "sheet-1",
        sheetName: "Leads",
        range: "A:Z",
        columnMapping: JSON.stringify(columnMapping),
      },
    });
    const noLastName = await nativeReviewedAgent(
      sheet({ firstName: "A", email: "B" }),
    );
    expect(
      (await warningsOf(noLastName.scope, noLastName.agentId)).join(),
    ).toMatch(/no valid configured provider target/);

    const mapped = await nativeReviewedAgent(
      sheet({ firstName: "A", lastName: "B" }),
    );
    expect((await warningsOf(mapped.scope, mapped.agentId)).join()).not.toMatch(
      /configured provider target/,
    );
  });

  test("a runtime that can't run the version stops approval before anything is frozen", async () => {
    const { scope, agentId } = await reviewedAgent();
    const before = await state(scope, agentId);
    const missing =
      "The voice runtime's .env has no CARTESIA_API_KEY (the agent's voice).";

    health = () => Response.json({ detail: missing }, { status: 503 });
    expect(await approveAgent(scope, agentId)).toEqual({
      error: `Not approved: ${missing}`,
    });
    health = () => {
      throw new TypeError("fetch failed");
    };
    expect(await approveAgent(scope, agentId)).toEqual({
      error: `Not approved: The voice runtime at ${RUNTIME} can't be reached. Is it running?`,
    });
    expect(await state(scope, agentId)).toEqual(before);
  });

  test("a health check that fails once the version is frozen leaves the agent FAILED, with the reason", async () => {
    const { scope, agentId } = await reviewedAgent();
    const down =
      "The voice runtime can't fetch the agent: The dashboard answered 500.";
    const answers = [
      Response.json({ ok: true }),
      Response.json({ detail: down }, { status: 503 }),
    ];
    health = () => answers.shift()!;

    expect(await approveAgent(scope, agentId)).toEqual({});

    const { agent, version } = await state(scope, agentId);
    expect(agent).toMatchObject({ status: "FAILED", statusReason: down });
    expect(version.state).toBe("approved");
  });

  test("a draft edited while it's being approved isn't approved", async () => {
    const { scope, agentId, spec } = await reviewedAgent();
    health = async () => {
      const workflow = structuredClone(spec.workflow);
      workflow.nodes.find((n) => n.id === "greet")!.name = "Hello";
      await saveDraftWorkflow(scope, agentId, workflow); // during the runtime check
      return Response.json({ ok: true });
    };

    expect(await approveAgent(scope, agentId)).toEqual({
      error: "The agent changed while it was being approved. Review it again.",
    });
    const { agent, version } = await state(scope, agentId);
    expect(agent.status).toBe("READY_FOR_REVIEW");
    expect(version.state).toBe("draft");
  });
});

describe("versions", () => {
  /** Each version: its number and state, whether it's the draft and whether it's in use, and its greeting step's name. */
  async function versionsOf(scope: OrgScope, agentId: string) {
    const { agent, versions } = (await getAgent(scope, agentId))!;
    return {
      status: agent.status,
      versions: versions.map((v) => ({
        number: v.number,
        state: v.state,
        draft: v.id === agent.draftVersionId,
        inUse: v.id === agent.deployedVersionId,
        greeting: v.spec?.workflow.nodes.find((n) => n.id === "greet")?.name,
      })),
    };
  }

  test("edits after approval start a new draft; approving it puts it in use; a version can be restored", async () => {
    const { scope, agentId, spec } = await reviewedAgent();
    expect(await approveAgent(scope, agentId)).toEqual({});
    const greeting = spec.workflow.nodes.find((n) => n.id === "greet")!.name;
    const renamed = (name: string) => {
      const workflow = structuredClone(spec.workflow);
      workflow.nodes.find((n) => n.id === "greet")!.name = name;
      return workflow;
    };

    // Two edits after the approval make one new draft, version 2; version 1 stays approved and in use.
    await saveDraftWorkflow(scope, agentId, renamed("Hello"));
    expect(
      await saveDraftWorkflow(scope, agentId, renamed("Hello there")),
    ).toEqual({ problems: 0 });
    expect(await versionsOf(scope, agentId)).toEqual({
      status: "OFFLINE",
      versions: [
        { number: 1, state: "approved", draft: false, inUse: true, greeting },
        {
          number: 2,
          state: "draft",
          draft: true,
          inUse: false,
          greeting: "Hello there",
        },
      ],
    });
    const found = (await getAgent(scope, agentId))!;
    expect(found.spec?.workflow).toEqual(renamed("Hello there")); // the pages edit the draft
    expect((await reviewDraft(scope, found))?.problems).toEqual([]);

    // Restoring version 1 replaces version 2's changes.
    const v1 = found.versions[0]!.id;
    expect(await restoreVersion(scope, agentId, v1)).toEqual({ version: 2 });
    const restored = (await getAgent(scope, agentId))!;
    expect((await reviewDraft(scope, restored))?.problems).toEqual([]);

    // Approving version 2 sets the agent up again and puts it in use.
    expect(await approveAgent(scope, agentId)).toEqual({});
    expect(await versionsOf(scope, agentId)).toEqual({
      status: "OFFLINE",
      versions: [
        { number: 1, state: "approved", draft: false, inUse: false, greeting },
        { number: 2, state: "approved", draft: true, inUse: true, greeting },
      ],
    });

    // Once the latest is approved, a restore starts version 3. Drafts and other agents' versions can't be restored.
    expect(await restoreVersion(scope, agentId, v1)).toEqual({ version: 3 });
    const v3 = (await getAgent(scope, agentId))!.agent.draftVersionId!;
    const refused = { error: "Only approved versions can be restored." };
    expect(await restoreVersion(scope, agentId, v3)).toEqual(refused);
    const other = await reviewedAgent();
    expect(await restoreVersion(other.scope, other.agentId, v1)).toEqual(
      refused,
    );
    const log = await withOrg(scope.organizationId, (tx) =>
      tx
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.action, "agent.version_restored"))
        .orderBy(auditLogs.createdAt),
    );
    expect(log.map((entry) => entry.data)).toEqual([
      { from: 1, version: 2 },
      { from: 1, version: 3 },
    ]);
  });
});

describe("going online", () => {
  /** An approved agent, offline, with version 1 in use; the runtime calls so far are forgotten. */
  async function offlineAgent() {
    const reviewed = await reviewedAgent();
    expect(await approveAgent(reviewed.scope, reviewed.agentId)).toEqual({});
    fetchMock.mockClear();
    return reviewed;
  }
  const agentOf = async (scope: OrgScope, agentId: string) =>
    (await state(scope, agentId)).agent;
  const fails = (detail: string) => () =>
    Response.json({ detail }, { status: 503 });
  const auditOf = (scope: OrgScope, agentId: string) =>
    withOrg(scope.organizationId, (tx) =>
      tx
        .select({ action: auditLogs.action, data: auditLogs.data })
        .from(auditLogs)
        .where(eq(auditLogs.targetId, agentId))
        .orderBy(auditLogs.createdAt),
    );

  test("going online checks the version in use with the runtime; taking it offline stops it", async () => {
    const { scope, agentId, versionId } = await offlineAgent();

    expect(await activateAgent(scope, agentId)).toEqual({});

    expect(await agentOf(scope, agentId)).toMatchObject({
      status: "ONLINE",
      statusReason: null,
      deployedVersionId: versionId,
    });
    const calls = fetchMock.mock.calls as [string, { headers: Headers }][];
    expect(
      calls.map(([url, { headers }]) => [
        url,
        readSessionToken(new Headers(headers).get("authorization")?.slice(7))
          ?.version,
      ]),
    ).toEqual([[`${RUNTIME}/health`, versionId]]);
    expect(await activateAgent(scope, agentId)).toEqual({
      error: "The agent is already online.",
    });

    expect(await deactivateAgent(scope, agentId)).toEqual({});
    expect((await agentOf(scope, agentId)).status).toBe("OFFLINE");
    expect(await deactivateAgent(scope, agentId)).toEqual({
      error: "The agent isn't online.",
    });
    expect((await auditOf(scope, agentId)).slice(-2)).toEqual([
      { action: "agent.activated", data: { version: 1 } },
      { action: "agent.deactivated", data: {} },
    ]);
  });

  test("a failed check leaves the agent FAILED with the reason; it goes online once the check passes", async () => {
    const { scope, agentId, spec } = await offlineAgent();
    const down =
      "The voice runtime's .env has no SARVAM_API_KEY (the LLM and Sarvam voices).";
    health = fails(down);

    expect(await activateAgent(scope, agentId)).toEqual({});
    expect(await agentOf(scope, agentId)).toMatchObject({
      status: "FAILED",
      statusReason: down,
    });
    expect((await auditOf(scope, agentId)).at(-1)).toEqual({
      action: "agent.activation_failed",
      data: { version: 1, reason: down },
    });

    health = () => Response.json({ ok: true });
    expect(await activateAgent(scope, agentId)).toEqual({});
    expect(await agentOf(scope, agentId)).toMatchObject({
      status: "ONLINE",
      statusReason: null,
    });

    // An integration deleted since approval no longer blocks going online: its action just can't run.
    await deactivateAgent(scope, agentId);
    await deleteIntegration(scope, spec.tools[0]!.integration_id!);
    expect(await activateAgent(scope, agentId)).toEqual({});
    expect(await agentOf(scope, agentId)).toMatchObject({ status: "ONLINE" });
  });

  test("while online, a failing check makes it DEGRADED with the reason, and a passing one ONLINE again", async () => {
    const { scope, agentId } = await offlineAgent();
    await activateAgent(scope, agentId);

    health = fails("The dashboard can't be reached.");
    expect(await checkAgentHealth(scope, agentId)).toEqual({
      status: "DEGRADED",
    });
    expect(await agentOf(scope, agentId)).toMatchObject({
      status: "DEGRADED",
      statusReason: "The dashboard can't be reached.",
    });
    health = fails("Still unreachable.");
    await checkAgentHealth(scope, agentId);
    expect((await agentOf(scope, agentId)).statusReason).toBe(
      "Still unreachable.",
    );
    health = () => Response.json({ ok: true });
    expect(await checkAgentHealth(scope, agentId)).toEqual({
      status: "ONLINE",
    });
    expect(await agentOf(scope, agentId)).toMatchObject({
      status: "ONLINE",
      statusReason: null,
    });

    await deactivateAgent(scope, agentId);
    fetchMock.mockClear();
    expect(await checkAgentHealth(scope, agentId)).toEqual({
      status: "OFFLINE",
    });
    expect(fetchMock).not.toHaveBeenCalled(); // an agent that isn't live isn't checked
  });

  test("an agent deleted while its checks run doesn't come back online", async () => {
    const { scope, agentId } = await offlineAgent();
    health = async () => {
      expect(await archiveAgent(scope, agentId)).toEqual({ ok: true }); // during the runtime check
      return Response.json({ ok: true });
    };

    expect(await activateAgent(scope, agentId)).toEqual({
      error: "The agent changed meanwhile. Try again.",
    });
    const [row] = await withOrg(scope.organizationId, (tx) =>
      tx.select().from(agents).where(eq(agents.id, agentId)),
    );
    expect(row!.status).toBe("ARCHIVED");
  });

  test("a version approved while online goes in use for new calls, and an earlier one can be put back", async () => {
    const { scope, agentId, versionId: v1, spec } = await offlineAgent();
    await activateAgent(scope, agentId);
    const workflow = structuredClone(spec.workflow);
    workflow.nodes.find((n) => n.id === "greet")!.name = "Hello";
    await saveDraftWorkflow(scope, agentId, workflow);
    const draft = (await getAgent(scope, agentId))!;
    const v2 = draft.agent.draftVersionId!;
    health = fails("Briefly down.");
    await checkAgentHealth(scope, agentId); // DEGRADED: the new version's passing check makes it ONLINE again
    health = () => Response.json({ ok: true });

    expect(await approveAgent(scope, agentId)).toEqual({});

    expect(await agentOf(scope, agentId)).toMatchObject({
      status: "ONLINE",
      statusReason: null,
      deployedVersionId: v2,
    });

    health = fails("Down.");
    expect(await deployVersion(scope, agentId, v1)).toEqual({
      error: "Not switched: Down.",
    });
    expect((await agentOf(scope, agentId)).deployedVersionId).toBe(v2);
    health = () => Response.json({ ok: true });
    expect(await deployVersion(scope, agentId, v1)).toEqual({});
    expect(await agentOf(scope, agentId)).toMatchObject({
      status: "ONLINE",
      deployedVersionId: v1,
    });
    expect(await deployVersion(scope, agentId, v1)).toEqual({
      error: "Version 1 is in use already.",
    });
    expect((await auditOf(scope, agentId)).at(-1)).toEqual({
      action: "agent.version_deployed",
      data: { version: 1, from: 2 },
    });
  });
});

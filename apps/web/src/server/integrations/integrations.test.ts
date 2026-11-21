import { randomBytes } from "node:crypto";

import type { Tool } from "@voice/agent-config";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { db } from "@/db";
import { auditLogs, integrationCredentials, users } from "@/db/schema";
import { callEndpoint } from "@/server/integrations/http";
import {
  deleteIntegration,
  executeTool,
  getIntegration,
  inputProblem,
  listIntegrations,
  runIntegration,
  saveIntegration,
  testIntegration,
} from "@/server/integrations/integrations";
import { startingOrganization } from "@/server/organizations";
import { type OrgScope, withOrg } from "@/server/tenancy";

// The business's API is simulated: callEndpoint is replaced, so no request leaves the test.
vi.mock("@/server/integrations/http", () => ({
  callEndpoint: vi.fn(async () => ({
    ok: true,
    status: 200,
    ms: 42,
    body: { status: "delivered" },
  })),
}));

async function newScope(): Promise<OrgScope> {
  const [user] = await db
    .insert(users)
    .values({ name: "Owner", email: `${crypto.randomUUID()}@example.com` })
    .returning({ id: users.id });
  return { userId: user!.id, ...(await startingOrganization(user!.id)) };
}

const orders = {
  name: "Order status",
  method: "GET",
  url: "https://orders.example.in/status",
  auth: "bearer",
  secret: "tok_live_123",
};

beforeEach(() =>
  vi.stubEnv("CREDENTIALS_KEY", randomBytes(32).toString("base64")),
);
afterEach(() => {
  vi.unstubAllEnvs();
  vi.mocked(callEndpoint).mockClear();
});

describe("integrations", () => {
  test("a saved secret is encrypted, never listed, and never audited", async () => {
    const scope = await newScope();
    const saved = await saveIntegration(scope, undefined, orders);
    if (!("id" in saved)) throw new Error(saved.error);

    const [listed] = await listIntegrations(scope);
    expect(listed).toMatchObject({
      name: "Order status",
      auth: "bearer",
      hasSecret: true,
    });
    expect(JSON.stringify(listed)).not.toContain("tok_live_123");
    const stored = await withOrg(scope.organizationId, (tx) =>
      tx
        .select()
        .from(integrationCredentials)
        .where(eq(integrationCredentials.integrationId, saved.id)),
    );
    expect(stored[0]?.secret).not.toContain("tok_live_123");
    const log = await withOrg(scope.organizationId, (tx) =>
      tx.select().from(auditLogs),
    );
    expect(log).toMatchObject([
      { action: "integration.created", data: { secretChanged: true } },
    ]);
    expect(JSON.stringify(log)).not.toContain("tok_live_123");
  });

  test("a run signs in with the decrypted secret, in the header the integration names", async () => {
    const scope = await newScope();
    const bearer = (await saveIntegration(scope, undefined, orders)) as {
      id: string;
    };
    const keyed = (await saveIntegration(scope, undefined, {
      ...orders,
      method: "POST",
      auth: "header",
      authHeader: "X-API-Key",
      secret: "key_456",
    })) as { id: string };

    await runIntegration(scope, bearer.id, { phone: "98480 12345" });
    await runIntegration(scope, keyed.id, {});

    expect(vi.mocked(callEndpoint).mock.calls.map(([call]) => call)).toEqual([
      {
        method: "GET",
        url: "https://orders.example.in/status",
        headers: { authorization: "Bearer tok_live_123" },
        input: { phone: "98480 12345" },
      },
      {
        method: "POST",
        url: "https://orders.example.in/status",
        headers: { "X-API-Key": "key_456" },
        input: {},
      },
    ]);
  });

  test("editing keeps the saved secret unless a new one is given; 'no sign-in' drops it", async () => {
    const scope = await newScope();
    const { id } = (await saveIntegration(scope, undefined, orders)) as {
      id: string;
    };

    expect(
      await saveIntegration(scope, id, {
        ...orders,
        name: "Orders",
        secret: "",
      }),
    ).toEqual({ id });
    await runIntegration(scope, id, {});
    expect(vi.mocked(callEndpoint).mock.calls[0]?.[0].headers).toEqual({
      authorization: "Bearer tok_live_123",
    });

    await saveIntegration(scope, id, { ...orders, auth: "none", secret: "" });
    expect((await getIntegration(scope, id))?.hasSecret).toBe(false);
  });

  test.each([
    [{ ...orders, secret: "" }, "Paste the token or key it signs in with."],
    [
      { ...orders, url: "ftp://orders.example.in" },
      "Use an http or https address.",
    ],
    [{ ...orders, auth: "header" }, "Name the header the key goes in."],
    [{ ...orders, name: " " }, "Give it a name."],
  ])("bad settings are refused: %o", async (input, error) => {
    expect(await saveIntegration(await newScope(), undefined, input)).toEqual({
      error,
    });
  });

  test("without CREDENTIALS_KEY a secret isn't saved", async () => {
    vi.stubEnv("CREDENTIALS_KEY", "");
    expect(
      await saveIntegration(await newScope(), undefined, orders),
    ).toMatchObject({
      error: expect.stringMatching(/CREDENTIALS_KEY/),
    });
  });

  test("another workspace can't see, run, change or delete it", async () => {
    const owner = await newScope();
    const { id } = (await saveIntegration(owner, undefined, orders)) as {
      id: string;
    };
    const other = await newScope();

    expect(await listIntegrations(other)).toEqual([]);
    expect(await getIntegration(other, id)).toBeUndefined();
    expect(await runIntegration(other, id, {})).toMatchObject({
      ok: false,
      error: "This integration doesn't exist.",
    });
    expect(await saveIntegration(other, id, orders)).toEqual({
      error: "This integration doesn't exist.",
    });
    expect(await deleteIntegration(other, id)).toBe(false);
    expect(callEndpoint).not.toHaveBeenCalled();
    expect(await getIntegration(owner, id)).toBeDefined();
  });

  test("a test run is remembered next to the integration", async () => {
    const scope = await newScope();
    const { id } = (await saveIntegration(scope, undefined, orders)) as {
      id: string;
    };

    await testIntegration(scope, id, { phone: "1" });

    expect(await getIntegration(scope, id)).toMatchObject({
      lastTestOk: true,
      lastTestSummary: "Answered 200 in 42 ms",
    });
  });
});

describe("running an agent's tool", () => {
  const tool: Tool = {
    id: "check_delivery_status",
    name: "Check delivery status",
    description: "Looks up an order.",
    input_schema: {
      type: "object",
      properties: { phone: { type: "string" }, quantity: { type: "integer" } },
      required: ["phone"],
    },
    integration_id: null,
  };

  test("a tool runs only when it's connected and its input fits the schema", async () => {
    const scope = await newScope();
    const { id } = (await saveIntegration(scope, undefined, orders)) as {
      id: string;
    };

    expect(await executeTool(scope, tool, { phone: "1" })).toMatchObject({
      error: expect.stringMatching(/isn't connected/),
    });
    const connected = { ...tool, integration_id: id };
    expect(await executeTool(scope, connected, {})).toMatchObject({
      error: '"phone" is needed.',
    });
    expect(await executeTool(scope, connected, { phone: "1" })).toMatchObject({
      ok: true,
      status: 200,
    });
    expect(callEndpoint).toHaveBeenCalledTimes(1);
  });

  test.each([
    [{ phone: "1", quantity: 2 }, undefined],
    [{ phone: "1", quantity: 2.5 }, '"quantity" should be a whole number.'],
    [{ phone: 98480 }, '"phone" should be text.'],
    [{ phone: "" }, '"phone" is needed.'],
  ])("inputProblem(%o) → %s", (input, problem) => {
    expect(inputProblem(tool.input_schema, input)).toBe(problem);
  });
});

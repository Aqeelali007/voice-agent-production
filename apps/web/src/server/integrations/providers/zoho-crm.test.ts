import { randomBytes } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { db } from "@/db";
import { integrations, users } from "@/db/schema";
import {
  loadOAuthCredential,
  replaceOAuthCredential,
  validateOAuthScopes,
} from "@/server/integrations/oauth";
import { saveOAuthClient } from "@/server/integrations/oauth-clients";
import { startingOrganization } from "@/server/organizations";
import { withOrg } from "@/server/tenancy";

import {
  createZohoCrmLead,
  updateZohoCrmLead,
  ZohoCrmError,
  type ZohoCrmFetch,
} from "./zoho-crm";

const ACCOUNTS = "https://accounts.zoho.in";
const API = "https://www.zohoapis.in";

beforeEach(() => {
  vi.stubEnv("CREDENTIALS_KEY", randomBytes(32).toString("base64"));
  vi.stubEnv("BETTER_AUTH_URL", "https://app.example.test");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function newScope(region = "in") {
  const [user] = await db
    .insert(users)
    .values({
      name: "Zoho CRM owner",
      email: `${crypto.randomUUID()}@example.com`,
    })
    .returning({ id: users.id });
  const scope = {
    userId: user!.id,
    ...(await startingOrganization(user!.id)),
  };
  await saveOAuthClient(scope, "zoho_crm", {
    clientId: "zoho-client",
    clientSecret: "zoho-secret",
    region,
  });
  return scope;
}

async function newConnection(
  options: {
    scopes?: string[];
    expiresAt?: string | null;
    status?: "connected" | "disconnected" | "needs_reconnect";
  } = {},
) {
  const scope = await newScope();
  const scopes = options.scopes ?? [
    "ZohoCRM.modules.leads.CREATE",
    "ZohoCRM.modules.leads.UPDATE",
    "ZohoCRM.org.READ",
  ];
  const [connection] = await withOrg(scope.organizationId, (tx) =>
    tx
      .insert(integrations)
      .values({
        organizationId: scope.organizationId,
        createdBy: scope.userId,
        name: "Zoho CRM",
        provider: "zoho_crm",
        connectionStatus: options.status ?? "connected",
        providerAccountId: "zoho-org-1",
        grantedScopes: scopes,
        connectionSettings: {
          region: "in",
          accountsDomain: "accounts.zoho.in",
          apiDomain: "www.zohoapis.in",
        },
        method: "POST",
        url: `${API}/crm/v8`,
      })
      .returning(),
  );
  await replaceOAuthCredential(scope, connection!.id, "zoho_crm", {
    accessToken: "encrypted-access-token",
    refreshToken: "encrypted-refresh-token",
    expiresAt:
      options.expiresAt === undefined
        ? new Date(Date.now() + 60_000).toISOString()
        : options.expiresAt,
    scopes,
  });
  return { scope, connection: connection! };
}

function success(leadId = "100000000000001") {
  return new Response(
    JSON.stringify({
      data: [
        {
          code: "SUCCESS",
          details: { id: leadId },
          message: "record added",
          status: "success",
        },
      ],
    }),
    { status: 201, headers: { "content-type": "application/json" } },
  );
}

describe("Zoho CRM lead create", () => {
  test("creates one allowlisted lead on the configured regional endpoint", async () => {
    const { scope, connection } = await newConnection();
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetch: ZohoCrmFetch = async (input, init) => {
      calls.push({ url: String(input), init });
      return success();
    };

    const result = await createZohoCrmLead(
      scope,
      connection.id,
      {
        lead: {
          firstName: "Ada",
          lastName: "Lovelace",
          email: "ada@example.test",
          phone: "+44 1234",
          company: "Analytical Engines",
          source: "Phone",
          notes: "Asked for a callback.",
        },
      },
      { fetch },
    );

    expect(result).toEqual({ kind: "crm_lead", leadId: "100000000000001" });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`${API}/crm/v8/Leads`);
    expect(calls[0]!.init).toMatchObject({
      method: "POST",
      redirect: "error",
      cache: "no-store",
    });
    expect(calls[0]!.init!.headers).toEqual({
      accept: "application/json",
      authorization: "Zoho-oauthtoken encrypted-access-token",
      "content-type": "application/json",
    });
    expect(JSON.parse(String(calls[0]!.init!.body))).toEqual({
      data: [
        {
          First_Name: "Ada",
          Last_Name: "Lovelace",
          Email: "ada@example.test",
          Phone: "+44 1234",
          Company: "Analytical Engines",
          Lead_Source: "Phone",
          Description: "Asked for a callback.",
        },
      ],
    });
  });

  test("rejects non-catalog input before any provider call", async () => {
    const { scope, connection } = await newConnection();
    const fetch = vi.fn<ZohoCrmFetch>();

    await expect(
      createZohoCrmLead(
        scope,
        connection.id,
        {
          lead: { lastName: "Safe" },
          module: "Contacts",
          url: "https://attacker.example",
          method: "DELETE",
          headers: { authorization: "attacker-token" },
          accessToken: "attacker-token",
        },
        { fetch },
      ),
    ).rejects.toMatchObject({ code: "invalid_input", retryable: false });
    expect(fetch).not.toHaveBeenCalled();
  });

  test("requires the create scope in both connection and token bundle", async () => {
    const required = "ZohoCRM.modules.leads.CREATE";
    expect(
      validateOAuthScopes(["ZohoCRM.modules.leads.UPDATE"], [required]).ok,
    ).toBe(false);
    const { scope, connection } = await newConnection({
      scopes: ["ZohoCRM.modules.leads.UPDATE", "ZohoCRM.org.READ"],
    });
    const fetch = vi.fn<ZohoCrmFetch>();

    await expect(
      createZohoCrmLead(
        scope,
        connection.id,
        { lead: { lastName: "Scope" } },
        { fetch },
      ),
    ).rejects.toMatchObject({ code: "insufficient_scope", retryable: false });
    expect(fetch).not.toHaveBeenCalled();
  });

  test("refuses a disconnected or expired connection before provider I/O", async () => {
    const disconnected = await newConnection({ status: "disconnected" });
    const fetch = vi.fn<ZohoCrmFetch>();
    await expect(
      createZohoCrmLead(
        disconnected.scope,
        disconnected.connection.id,
        { lead: { lastName: "Disconnected" } },
        { fetch },
      ),
    ).rejects.toMatchObject({ code: "connection_unavailable" });

    const expired = await newConnection({
      expiresAt: new Date(Date.now() - 1).toISOString(),
      scopes: ["ZohoCRM.modules.leads.CREATE"],
    });
    const refreshed = vi.fn<ZohoCrmFetch>(async (input, init) => {
      if (String(input) === "https://accounts.zoho.in/oauth/v2/token")
        return new Response(
          JSON.stringify({
            access_token: "rotated-access-token",
            token_type: "Bearer",
            expires_in: 3600,
            api_domain: API,
            scope: "ZohoCRM.modules.leads.CREATE",
          }),
          { status: 200 },
        );
      expect(init?.headers).toEqual({
        accept: "application/json",
        authorization: "Zoho-oauthtoken rotated-access-token",
        "content-type": "application/json",
      });
      return success();
    });
    await expect(
      createZohoCrmLead(
        expired.scope,
        expired.connection.id,
        { lead: { lastName: "Expired" } },
        { fetch: refreshed },
      ),
    ).resolves.toEqual({ kind: "crm_lead", leadId: "100000000000001" });
    expect(refreshed).toHaveBeenCalledTimes(2);
    expect(
      await loadOAuthCredential(expired.scope, expired.connection.id),
    ).toMatchObject({
      accessToken: "rotated-access-token",
      refreshToken: "encrypted-refresh-token",
      scopes: ["ZohoCRM.modules.leads.CREATE"],
    });
  });

  test("refreshes a definitely rejected token once before one new write", async () => {
    const { scope, connection } = await newConnection();
    const calls: string[] = [];
    let writes = 0;
    const fetch: ZohoCrmFetch = async (input) => {
      const url = String(input);
      calls.push(url);
      if (url === "https://accounts.zoho.in/oauth/v2/token")
        return new Response(
          JSON.stringify({
            access_token: "recovered-access-token",
            refresh_token: "rotated-refresh-token",
            token_type: "Bearer",
            expires_in: 3600,
            api_domain: API,
            scope:
              "ZohoCRM.modules.leads.CREATE,ZohoCRM.modules.leads.UPDATE,ZohoCRM.org.READ",
          }),
          { status: 200 },
        );
      writes += 1;
      return writes === 1
        ? new Response("expired token", { status: 401 })
        : success();
    };

    await expect(
      createZohoCrmLead(
        scope,
        connection.id,
        { lead: { lastName: "Refresh" } },
        { fetch },
      ),
    ).resolves.toEqual({ kind: "crm_lead", leadId: "100000000000001" });
    expect(calls).toEqual([
      `${API}/crm/v8/Leads`,
      "https://accounts.zoho.in/oauth/v2/token",
      `${API}/crm/v8/Leads`,
    ]);
    expect(await loadOAuthCredential(scope, connection.id)).toMatchObject({
      accessToken: "recovered-access-token",
      refreshToken: "rotated-refresh-token",
    });
  });

  test("serializes concurrent refreshes and preserves the rotated encrypted bundle", async () => {
    const { scope, connection } = await newConnection({
      expiresAt: null,
    });
    let releaseRefresh!: () => void;
    const refreshGate = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });
    let refreshes = 0;
    let writes = 0;
    const fetch: ZohoCrmFetch = async (input) => {
      if (String(input) === "https://accounts.zoho.in/oauth/v2/token") {
        refreshes += 1;
        await refreshGate;
        return new Response(
          JSON.stringify({
            access_token: "shared-refreshed-token",
            token_type: "Bearer",
            expires_in: 3600,
            api_domain: API,
          }),
          { status: 200 },
        );
      }
      writes += 1;
      return success();
    };

    const first = createZohoCrmLead(
      scope,
      connection.id,
      { lead: { lastName: "First" } },
      { fetch },
    );
    const second = createZohoCrmLead(
      scope,
      connection.id,
      { lead: { lastName: "Second" } },
      { fetch },
    );
    await vi.waitFor(() => expect(refreshes).toBe(1));
    releaseRefresh();
    await expect(Promise.all([first, second])).resolves.toEqual([
      { kind: "crm_lead", leadId: "100000000000001" },
      { kind: "crm_lead", leadId: "100000000000001" },
    ]);
    expect(refreshes).toBe(1);
    expect(writes).toBe(2);
    expect(await loadOAuthCredential(scope, connection.id)).toMatchObject({
      accessToken: "shared-refreshed-token",
      refreshToken: "encrypted-refresh-token",
    });
  });

  test("does not write when refresh body consumption times out", async () => {
    const { scope, connection } = await newConnection({
      expiresAt: new Date(Date.now() - 1).toISOString(),
    });
    let apiWrites = 0;
    const fetch: ZohoCrmFetch = async (input) => {
      if (String(input) === `${ACCOUNTS}/oauth/v2/token`)
        return new Response(new ReadableStream({ start() {} }), {
          status: 200,
        });
      apiWrites += 1;
      return success();
    };

    await expect(
      createZohoCrmLead(
        scope,
        connection.id,
        { lead: { lastName: "No write" } },
        { fetch, timeoutMs: 10 },
      ),
    ).rejects.toMatchObject({
      code: "authentication",
      outcome: "failed",
    });
    expect(apiWrites).toBe(0);
    expect(await loadOAuthCredential(scope, connection.id)).toMatchObject({
      accessToken: "encrypted-access-token",
      refreshToken: "encrypted-refresh-token",
    });
  });

  test("rejects stored Zoho domains outside the region's allowlisted values", async () => {
    for (const settings of [
      {
        region: "in",
        accountsDomain: "accounts.zoho.in",
        apiDomain: "attacker.example",
      },
      {
        region: "in",
        accountsDomain: "attacker.example",
        apiDomain: "www.zohoapis.in",
      },
    ]) {
      const { scope, connection } = await newConnection();
      await withOrg(scope.organizationId, (tx) =>
        tx
          .update(integrations)
          .set({ connectionSettings: settings })
          .where(eq(integrations.id, connection.id)),
      );
      const fetch = vi.fn<ZohoCrmFetch>();
      await expect(
        createZohoCrmLead(
          scope,
          connection.id,
          { lead: { lastName: "X" } },
          { fetch },
        ),
      ).rejects.toMatchObject({ code: "configuration" });
      expect(fetch).not.toHaveBeenCalled();
    }
  });

  test("does not trust a stored provider URL or region that drifted from configuration", async () => {
    const { scope, connection } = await newConnection();
    await withOrg(scope.organizationId, (tx) =>
      tx
        .update(integrations)
        .set({
          url: "https://attacker.example/crm/v8",
          connectionSettings: {
            region: "us",
            apiDomain: "www.zohoapis.com",
          },
        })
        .where(eq(integrations.id, connection.id)),
    );
    const fetch = vi.fn<ZohoCrmFetch>();

    await expect(
      createZohoCrmLead(
        scope,
        connection.id,
        { lead: { lastName: "Region" } },
        { fetch },
      ),
    ).rejects.toMatchObject({ code: "configuration" });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("Zoho CRM lead update", () => {
  test("updates one explicit lead with only approved fields", async () => {
    const { scope, connection } = await newConnection();
    const leadId = "100000000000777";
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetch: ZohoCrmFetch = async (input, init) => {
      calls.push({ url: String(input), init });
      return success(leadId);
    };

    const result = await updateZohoCrmLead(
      scope,
      connection.id,
      { leadId, lead: { lastName: "Updated", company: "New Company" } },
      { fetch },
    );

    expect(result).toEqual({ kind: "crm_lead", leadId });
    expect(calls[0]!.url).toBe(
      `${API}/crm/v8/Leads/${encodeURIComponent(leadId)}`,
    );
    expect(calls[0]!.init).toMatchObject({ method: "PUT" });
    expect(JSON.parse(String(calls[0]!.init!.body))).toEqual({
      data: [{ id: leadId, Last_Name: "Updated", Company: "New Company" }],
    });
  });

  test("requires an explicit lead id and at least one allowed changed field", async () => {
    const { scope, connection } = await newConnection();
    const fetch = vi.fn<ZohoCrmFetch>();

    await expect(
      updateZohoCrmLead(
        scope,
        connection.id,
        { lead: { lastName: "Missing id" } },
        { fetch },
      ),
    ).rejects.toMatchObject({ code: "invalid_input" });
    await expect(
      updateZohoCrmLead(
        scope,
        connection.id,
        { leadId: "100", lead: {} },
        { fetch },
      ),
    ).rejects.toMatchObject({ code: "invalid_input" });
    expect(fetch).not.toHaveBeenCalled();
  });

  test("encodes lead ids and rejects a mismatched provider record id", async () => {
    const { scope, connection } = await newConnection();
    const leadId = "lead/with/slash";
    const seen: string[] = [];
    const fetch: ZohoCrmFetch = async (input) => {
      seen.push(String(input));
      return success("different-id");
    };

    await expect(
      updateZohoCrmLead(
        scope,
        connection.id,
        { leadId, lead: { phone: "555" } },
        { fetch },
      ),
    ).rejects.toMatchObject({ code: "invalid_response", retryable: false });
    expect(seen[0]).toBe(`${API}/crm/v8/Leads/${encodeURIComponent(leadId)}`);
  });
});

describe("Zoho CRM failure normalization", () => {
  test.each([
    [401, "authentication"],
    [403, "authorization"],
    [408, "outcome_unknown"],
    [429, "rate_limited"],
    [400, "provider_validation"],
    [422, "provider_validation"],
    [500, "outcome_unknown"],
    [503, "outcome_unknown"],
  ])(
    "normalizes HTTP %i as %s without provider response text",
    async (status, code) => {
      const { scope, connection } = await newConnection();
      const fetch: ZohoCrmFetch = async () =>
        new Response(`SECRET provider detail ${status}`, { status });

      await expect(
        createZohoCrmLead(
          scope,
          connection.id,
          { lead: { lastName: "Error" } },
          { fetch },
        ),
      ).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof ZohoCrmError &&
          error.code === code &&
          !error.message.includes("SECRET") &&
          error.retryable === false,
      );
    },
  );

  test("normalizes malformed or partial success as sanitized provider failures", async () => {
    const { scope, connection } = await newConnection();
    const malformed: ZohoCrmFetch = async () =>
      new Response('{"data":[{"secret":"never expose"}]}', { status: 200 });
    await expect(
      createZohoCrmLead(
        scope,
        connection.id,
        { lead: { lastName: "Malformed" } },
        { fetch: malformed },
      ),
    ).rejects.toMatchObject({ code: "invalid_response" });

    const partial: ZohoCrmFetch = async () =>
      new Response(
        JSON.stringify({
          data: [
            {
              code: "INVALID_DATA",
              message: "provider secret",
              status: "error",
            },
          ],
        }),
        { status: 207 },
      );
    await expect(
      createZohoCrmLead(
        scope,
        connection.id,
        { lead: { lastName: "Partial" } },
        { fetch: partial },
      ),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ZohoCrmError &&
        error.code === "provider_validation" &&
        !error.message.includes("provider secret"),
    );
  });

  test("marks transport ambiguity and never retries the write", async () => {
    const { scope, connection } = await newConnection();
    const fetch = vi.fn<ZohoCrmFetch>(async () => {
      throw new Error("socket closed with secret response");
    });

    await expect(
      createZohoCrmLead(
        scope,
        connection.id,
        { lead: { lastName: "Ambiguous" } },
        { fetch },
      ),
    ).rejects.toMatchObject({
      code: "outcome_unknown",
      outcome: "unknown",
      retryable: false,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  test("bounds both declared and actual UTF-8 response bytes", async () => {
    const { scope, connection } = await newConnection();
    const declared = await new Response(JSON.stringify({ data: [] }), {
      status: 200,
      headers: { "content-length": "65537" },
    });
    const declaredFetch: ZohoCrmFetch = async () => declared;
    await expect(
      createZohoCrmLead(
        scope,
        connection.id,
        { lead: { lastName: "Declared" } },
        { fetch: declaredFetch },
      ),
    ).rejects.toMatchObject({
      code: "invalid_response",
      outcome: "unknown",
    });

    const payload = JSON.stringify({
      data: [
        {
          code: "SUCCESS",
          details: { id: "100000000000001" },
          status: "success",
        },
      ],
      padding: "😀".repeat(20_000),
    });
    expect(new TextEncoder().encode(payload).byteLength).toBeGreaterThan(
      65_536,
    );
    expect(payload.length).toBeLessThan(65_536);
    const actualFetch: ZohoCrmFetch = async () =>
      new Response(payload, { status: 200 });
    await expect(
      createZohoCrmLead(
        scope,
        connection.id,
        { lead: { lastName: "Actual" } },
        { fetch: actualFetch },
      ),
    ).rejects.toMatchObject({
      code: "invalid_response",
      outcome: "unknown",
    });
  });

  test("normalizes response-body failures after a write as unknown", async () => {
    const { scope, connection } = await newConnection();
    const bodyFailure: ZohoCrmFetch = async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new Error("SECRET body failure"));
          },
        }),
        { status: 200 },
      );

    await expect(
      createZohoCrmLead(
        scope,
        connection.id,
        { lead: { lastName: "Body" } },
        { fetch: bodyFailure },
      ),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ZohoCrmError &&
        error.code === "invalid_response" &&
        error.outcome === "unknown" &&
        !error.message.includes("SECRET"),
    );
  });

  test("normalizes a timeout during body consumption as unknown", async () => {
    const { scope, connection } = await newConnection();
    const hangingBody: ZohoCrmFetch = async () =>
      new Response(new ReadableStream({ start() {} }), { status: 200 });

    await expect(
      createZohoCrmLead(
        scope,
        connection.id,
        { lead: { lastName: "Timeout" } },
        { fetch: hangingBody, timeoutMs: 10 },
      ),
    ).rejects.toMatchObject({
      code: "outcome_unknown",
      outcome: "unknown",
    });
  });
});

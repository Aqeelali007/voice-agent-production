import { randomBytes } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { db } from "@/db";
import { integrationCredentials, integrations, users } from "@/db/schema";
import { openOAuthTokenBundle } from "@/server/integrations/secrets";
import { startingOrganization } from "@/server/organizations";
import { saveOAuthClient } from "@/server/integrations/oauth-clients";
import { zohoRegionSettings } from "./zoho-regions";
import { OAuthSecurityError } from "@/server/integrations/oauth";
import * as tenancy from "@/server/tenancy";
import { withOrg } from "@/server/tenancy";

import { GET as zohoCallbackRoute } from "@/app/api/integrations/zoho/callback/route";
import { GET as zohoStartRoute } from "@/app/api/integrations/zoho/start/route";
import * as zoho from "./zoho";
import {
  completeZohoOAuth,
  getZohoOAuthConfig,
  startZohoOAuth,
  ZOHO_CRM_OAUTH_SCOPES,
  type ZohoOAuthFetch,
} from "./zoho";

const CALLBACK = "https://app.example.test/api/integrations/zoho/callback";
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

async function bareScope() {
  const [user] = await db
    .insert(users)
    .values({
      name: "Zoho owner",
      email: `${crypto.randomUUID()}@example.com`,
    })
    .returning({ id: users.id });
  return {
    userId: user!.id,
    ...(await startingOrganization(user!.id)),
  };
}

/** A workspace that has saved its own Zoho OAuth app in the India data centre. */
async function newScope(region = "in") {
  const scope = await bareScope();
  await saveOAuthClient(scope, "zoho_crm", {
    clientId: "zoho-client",
    clientSecret: "zoho-secret",
    region,
  });
  return scope;
}

function tokenBoundary(
  options: {
    accountId?: string;
    apiDomain?: string;
    tokenStatus?: number;
    orgStatus?: number;
    scope?: string;
    refreshToken?: string | null;
  } = {},
) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetch: ZohoOAuthFetch = async (input, init) => {
    const url = String(input);
    calls.push({ url, init });
    if (url === `${ACCOUNTS}/oauth/v2/token`) {
      return new Response(
        JSON.stringify({
          access_token: "zoho-access",
          refresh_token:
            options.refreshToken === null
              ? undefined
              : (options.refreshToken ?? "zoho-refresh"),
          token_type: "Bearer",
          expires_in: 3600,
          api_domain: options.apiDomain ?? API,
          scope: options.scope,
        }),
        { status: options.tokenStatus ?? 200 },
      );
    }
    if (url === `${API}/crm/v8/org`) {
      return new Response(
        JSON.stringify({
          org: [{ id: options.accountId ?? "zoho-org-1" }],
        }),
        { status: options.orgStatus ?? 200 },
      );
    }
    throw new Error(`Unexpected endpoint: ${url}`);
  };
  return { fetch, calls };
}

describe("Zoho OAuth configuration", () => {
  test("derives fixed auth and API origins from the workspace's chosen region", async () => {
    const scope = await newScope();
    expect(await getZohoOAuthConfig(scope)).toMatchObject({
      region: "in",
      accountsOrigin: ACCOUNTS,
      apiOrigin: API,
      accountsDomain: "accounts.zoho.in",
      apiDomain: "www.zohoapis.in",
      redirectUri: CALLBACK,
    });
    expect(ZOHO_CRM_OAUTH_SCOPES).toEqual([
      "ZohoCRM.modules.leads.CREATE",
      "ZohoCRM.modules.leads.UPDATE",
      "ZohoCRM.org.READ",
    ]);
  });

  test("rejects free-text domains and unknown regions; platform env is ignored", async () => {
    vi.stubEnv("ZOHO_INTEGRATION_CLIENT_ID", "platform");
    vi.stubEnv("ZOHO_INTEGRATION_REGION", "in");
    const none = await bareScope();
    expect(await getZohoOAuthConfig(none)).toBeUndefined();

    for (const region of [
      "attacker.example",
      "https://accounts.attacker.example",
      "__proto__",
      "constructor",
      "",
    ]) {
      const scope = await bareScope();
      await expect(
        saveOAuthClient(scope, "zoho_crm", {
          clientId: "c",
          clientSecret: "s",
          region,
        }),
      ).resolves.toMatchObject({ error: expect.any(String) });
      expect(await getZohoOAuthConfig(scope)).toBeUndefined();
    }
    expect(zohoRegionSettings("attacker.example")).toBeUndefined();
  });

  test("starts against only the configured account server with minimum CRM scopes and state", async () => {
    const scope = await newScope();
    const authorization = new URL(await startZohoOAuth(scope));

    expect(authorization.origin + authorization.pathname).toBe(
      `${ACCOUNTS}/oauth/v2/auth`,
    );
    expect(authorization.searchParams.get("client_id")).toBe("zoho-client");
    expect(authorization.searchParams.get("redirect_uri")).toBe(CALLBACK);
    expect(authorization.searchParams.get("scope")).toBe(
      ZOHO_CRM_OAUTH_SCOPES.join(","),
    );
    expect(authorization.searchParams.get("access_type")).toBe("offline");
    expect(authorization.searchParams.get("prompt")).toBe("consent");
    expect(authorization.searchParams.get("state")).toMatch(
      /^[A-Za-z0-9_-]{43}$/,
    );
    expect(authorization.searchParams.has("code_challenge")).toBe(false);
  });
});

describe("Zoho OAuth callback", () => {
  test("exchanges on the configured boundary, validates account identity, and encrypts the token bundle", async () => {
    const scope = await newScope();
    const start = new URL(await startZohoOAuth(scope));
    const state = start.searchParams.get("state")!;
    const boundary = tokenBoundary();

    const result = await completeZohoOAuth(
      scope,
      `${CALLBACK}?code=grant-code&state=${state}&location=in&accounts-server=${encodeURIComponent(ACCOUNTS)}`,
      { fetch: boundary.fetch },
    );

    expect(boundary.calls.map((call) => call.url)).toEqual([
      `${ACCOUNTS}/oauth/v2/token`,
      `${API}/crm/v8/org`,
    ]);
    const tokenRequest = boundary.calls[0]!.init!;
    expect(tokenRequest.redirect).toBe("error");
    expect(String(tokenRequest.body)).toContain(
      "grant_type=authorization_code",
    );
    expect(String(tokenRequest.body)).toContain("client_secret=zoho-secret");
    expect(result).toEqual({
      integrationId: expect.any(String),
      providerAccountId: "zoho-org-1",
    });

    const [connection] = await withOrg(scope.organizationId, (tx) =>
      tx
        .select()
        .from(integrations)
        .where(eq(integrations.id, result.integrationId)),
    );
    expect(connection).toMatchObject({
      provider: "zoho_crm",
      providerAccountId: "zoho-org-1",
      connectionStatus: "connected",
      grantedScopes: [...ZOHO_CRM_OAUTH_SCOPES],
      connectionSettings: {
        region: "in",
        accountsDomain: "accounts.zoho.in",
        apiDomain: "www.zohoapis.in",
      },
    });
    const [stored] = await withOrg(scope.organizationId, (tx) =>
      tx
        .select()
        .from(integrationCredentials)
        .where(eq(integrationCredentials.integrationId, result.integrationId)),
    );
    expect(stored!.secret).not.toContain("zoho-access");
    expect(
      openOAuthTokenBundle(stored!.secret, result.integrationId),
    ).toMatchObject({
      accessToken: "zoho-access",
      refreshToken: "zoho-refresh",
      scopes: [...ZOHO_CRM_OAUTH_SCOPES],
    });
  });

  describe("Zoho OAuth routes", () => {
    test("starts from the authenticated workspace without accepting a client endpoint", async () => {
      const scope = { userId: "u-1", organizationId: "o-1", role: "owner" };
      vi.spyOn(tenancy, "requireOrg").mockResolvedValue(scope);
      const start = vi
        .spyOn(zoho, "startZohoOAuth")
        .mockResolvedValue(`${ACCOUNTS}/oauth/v2/auth?state=trusted`);

      const response = await zohoStartRoute();

      expect(start).toHaveBeenCalledWith(scope);
      expect(response.status).toBe(307);
      expect(response.headers.get("location")).toBe(
        `${ACCOUNTS}/oauth/v2/auth?state=trusted`,
      );
    });

    test("returns to the configured app origin and normalizes reconnect failures", async () => {
      const scope = { userId: "u-1", organizationId: "o-1", role: "owner" };
      vi.spyOn(tenancy, "requireOrg").mockResolvedValue(scope);
      const complete = vi
        .spyOn(zoho, "completeZohoOAuth")
        .mockRejectedValue(new OAuthSecurityError("insufficient_scope"));
      const request = new Request(
        `${CALLBACK}?code=secret-code&state=secret-state`,
      );

      const response = await zohoCallbackRoute(request);
      const location = new URL(response.headers.get("location")!);

      expect(complete).toHaveBeenCalledWith(scope, request.url);
      expect(location.origin).toBe(new URL(CALLBACK).origin);
      expect(location.searchParams.get("oauth")).toBe("reconnect_required");
      expect(location.searchParams.get("reason")).toBe("insufficient_scope");
      expect(response.headers.get("location")).not.toContain("secret-code");
      expect(response.headers.get("location")).not.toContain("secret-state");
    });

    test("behind a tunnel: completes against the public address and returns there; forged state still fails", async () => {
      vi.stubEnv("BETTER_AUTH_URL", "https://x.ngrok-free.dev/");
      const scope = await newScope();
      vi.spyOn(tenancy, "requireOrg").mockResolvedValue(scope);
      const authorization = new URL(await startZohoOAuth(scope));
      const boundary = tokenBoundary({
        scope: ZOHO_CRM_OAUTH_SCOPES.join(","),
      });
      vi.spyOn(globalThis, "fetch").mockImplementation(boundary.fetch);
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const local = "http://localhost:3000/api/integrations/zoho/callback";

      const ok = await zohoCallbackRoute(
        new Request(
          `${local}?code=c&state=${authorization.searchParams.get("state")}`,
        ),
      );
      const forged = await zohoCallbackRoute(
        new Request(`${local}?code=c&state=forged`),
      );

      const expected =
        "https://x.ngrok-free.dev/api/integrations/zoho/callback";
      expect(authorization.searchParams.get("redirect_uri")).toBe(expected);
      expect(
        new URLSearchParams(String(boundary.calls[0]!.init!.body)).get(
          "redirect_uri",
        ),
      ).toBe(expected);
      expect(ok.headers.get("location")).toBe(
        "https://x.ngrok-free.dev/integrations?oauth=connected&provider=zoho_crm",
      );
      expect(forged.headers.get("location")).toBe(
        "https://x.ngrok-free.dev/integrations?oauth=reconnect_required&provider=zoho_crm&reason=invalid_state",
      );
      expect(boundary.calls).toHaveLength(2);
    });

    test("rejects non-managers on start and callback before any OAuth work", async () => {
      const scope = { userId: "u-2", organizationId: "o-1", role: "member" };
      vi.spyOn(tenancy, "requireOrg").mockResolvedValue(scope);
      const start = vi.spyOn(zoho, "startZohoOAuth");
      const complete = vi.spyOn(zoho, "completeZohoOAuth");

      const startResponse = await zohoStartRoute();
      const callbackResponse = await zohoCallbackRoute(
        new Request(`${CALLBACK}?code=secret-code&state=secret-state`),
      );

      expect(startResponse.status).toBe(403);
      expect(callbackResponse.headers.get("location")).toContain(
        "oauth=reconnect_required",
      );
      expect(callbackResponse.headers.get("location")).not.toContain("secret");
      expect(start).not.toHaveBeenCalled();
      expect(complete).not.toHaveBeenCalled();
    });
  });

  test("service rejects a non-manager on start and completion", async () => {
    const scope = { ...(await newScope()), role: "member" };
    await expect(startZohoOAuth(scope)).rejects.toMatchObject({
      code: "invalid_connection",
    });
    await expect(
      completeZohoOAuth(scope, `${CALLBACK}?code=c&state=s`),
    ).rejects.toMatchObject({ code: "invalid_connection" });
  });

  test("rejects attacker callback hosts, regions, and token API domains before provider account use", async () => {
    const scope = await newScope();
    const first = new URL(await startZohoOAuth(scope));
    const firstState = first.searchParams.get("state")!;
    const boundary = tokenBoundary();
    await expect(
      completeZohoOAuth(
        scope,
        `${CALLBACK}?code=x&state=${firstState}&accounts-server=${encodeURIComponent("https://attacker.example")}`,
        { fetch: boundary.fetch },
      ),
    ).rejects.toMatchObject({ code: "invalid_callback" });
    expect(boundary.calls).toHaveLength(0);

    const second = new URL(await startZohoOAuth(scope));
    await expect(
      completeZohoOAuth(
        scope,
        `${CALLBACK}?code=x&state=${second.searchParams.get("state")}&location=eu`,
        { fetch: boundary.fetch },
      ),
    ).rejects.toMatchObject({ code: "invalid_callback" });
    expect(boundary.calls).toHaveLength(0);

    const third = new URL(await startZohoOAuth(scope));
    await expect(
      completeZohoOAuth(
        scope,
        `${CALLBACK}?code=x&state=${third.searchParams.get("state")}`,
        {
          fetch: tokenBoundary({ apiDomain: "https://attacker.example" }).fetch,
        },
      ),
    ).rejects.toMatchObject({ code: "invalid_callback" });
  });

  test("normalizes denied or insufficient scopes without leaking provider responses", async () => {
    const scope = await newScope();
    const start = new URL(await startZohoOAuth(scope));
    await expect(
      completeZohoOAuth(
        scope,
        `${CALLBACK}?error=access_denied&state=${start.searchParams.get("state")}`,
        { fetch: tokenBoundary().fetch },
      ),
    ).rejects.toMatchObject({
      code: "insufficient_scope",
      userMessage:
        "The provider connection did not grant all required permissions. Please reconnect and approve every requested permission.",
    });

    const retry = new URL(await startZohoOAuth(scope));
    await expect(
      completeZohoOAuth(
        scope,
        `${CALLBACK}?code=x&state=${retry.searchParams.get("state")}`,
        { fetch: tokenBoundary({ orgStatus: 401 }).fetch },
      ),
    ).rejects.toMatchObject({ code: "insufficient_scope" });
  });

  test("refuses reconnecting an existing connection to a different Zoho organization", async () => {
    const scope = await newScope();
    const first = new URL(await startZohoOAuth(scope));
    await completeZohoOAuth(
      scope,
      `${CALLBACK}?code=one&state=${first.searchParams.get("state")}`,
      { fetch: tokenBoundary({ accountId: "zoho-org-1" }).fetch },
    );

    const insufficient = new URL(await startZohoOAuth(scope));
    await expect(
      completeZohoOAuth(
        scope,
        `${CALLBACK}?code=denied&state=${insufficient.searchParams.get("state")}`,
        { fetch: tokenBoundary({ orgStatus: 401 }).fetch },
      ),
    ).rejects.toMatchObject({ code: "insufficient_scope" });
    const [needsReconnect] = await withOrg(scope.organizationId, (tx) =>
      tx.select().from(integrations),
    );
    expect(needsReconnect).toMatchObject({
      connectionStatus: "needs_reconnect",
      connectionErrorCode: "insufficient_scope",
    });

    const second = new URL(await startZohoOAuth(scope));
    await expect(
      completeZohoOAuth(
        scope,
        `${CALLBACK}?code=two&state=${second.searchParams.get("state")}`,
        { fetch: tokenBoundary({ accountId: "zoho-org-2" }).fetch },
      ),
    ).rejects.toMatchObject({ code: "invalid_connection" });

    const reconnect = new URL(await startZohoOAuth(scope));
    const completed = await completeZohoOAuth(
      scope,
      `${CALLBACK}?code=three&state=${reconnect.searchParams.get("state")}`,
      {
        fetch: tokenBoundary({
          accountId: "zoho-org-1",
          refreshToken: null,
        }).fetch,
      },
    );
    const [credential] = await withOrg(scope.organizationId, (tx) =>
      tx
        .select()
        .from(integrationCredentials)
        .where(
          eq(integrationCredentials.integrationId, completed.integrationId),
        ),
    );
    expect(
      openOAuthTokenBundle(credential!.secret, completed.integrationId)
        ?.refreshToken,
    ).toBe("zoho-refresh");
  });
});

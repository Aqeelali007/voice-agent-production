import { randomBytes } from "node:crypto";

import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { db } from "@/db";
import {
  integrationCredentials,
  integrationOAuthStates,
  integrations,
  users,
} from "@/db/schema";
import { GET as googleCallback } from "@/app/api/integrations/google/callback/route";
import { GET as googleStart } from "@/app/api/integrations/google/start/route";
import { openOAuthTokenBundle } from "@/server/integrations/secrets";
import { startingOrganization } from "@/server/organizations";
import { withOrg, requireOrg } from "@/server/tenancy";
import {
  completeGoogleIntegrationOAuth,
  GOOGLE_OAUTH_ENDPOINTS,
  googleIntegrationScopes,
  startGoogleIntegrationOAuth,
  type GoogleOAuthBoundary,
} from "@/server/integrations/providers/google";

vi.mock("@/server/tenancy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/tenancy")>()),
  requireOrg: vi.fn(),
}));

const CALLBACK = "https://app.example.test/api/integrations/google/callback";
const CALENDAR_SCOPES = [
  "https://www.googleapis.com/auth/calendar.events.freebusy",
  "https://www.googleapis.com/auth/calendar.events",
  "openid",
  "email",
];
const SHEETS_SCOPES = [
  "https://www.googleapis.com/auth/spreadsheets",
  "openid",
  "email",
];

beforeEach(() => {
  vi.stubEnv("CREDENTIALS_KEY", randomBytes(32).toString("base64"));
  vi.stubEnv("BETTER_AUTH_URL", "https://app.example.test");
  vi.stubEnv("GOOGLE_INTEGRATION_CLIENT_ID", "google-integration-client");
  vi.stubEnv("GOOGLE_INTEGRATION_CLIENT_SECRET", "google-integration-secret");
  // Pinned: an empty value would fall back to the developer's repo-root .env (env() reads it too).
  vi.stubEnv("GOOGLE_INTEGRATION_REDIRECT_URI", CALLBACK);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.mocked(requireOrg).mockReset();
});

async function bareScope(name: string) {
  const [user] = await db
    .insert(users)
    .values({ name, email: `${crypto.randomUUID()}@example.com` })
    .returning({ id: users.id });
  return {
    userId: user!.id,
    ...(await startingOrganization(user!.id)),
  };
}

/** A workspace; Google credentials come from the platform env set in beforeEach. */
async function newScope(name: string) {
  const scope = await bareScope(name);
  return scope;
}

function fakeBoundary(scopes = CALENDAR_SCOPES): GoogleOAuthBoundary {
  return {
    exchangeCode: vi.fn(async () => ({
      access_token: "access-secret",
      refresh_token: "refresh-secret",
      expires_in: 3600,
      // Google returns the long name for the "email" scope.
      scope: scopes
        .join(" ")
        .replace(
          /(^| )email( |$)/,
          "$1https://www.googleapis.com/auth/userinfo.email$2",
        ),
      token_type: "Bearer",
    })),
    getUserInfo: vi.fn(async () => ({
      sub: "google-account-123",
      email: "customer@example.com",
      email_verified: true,
    })),
  };
}

describe("Google customer OAuth configuration", () => {
  test("records the current official endpoints and minimum Calendar and Sheets scopes", () => {
    expect(GOOGLE_OAUTH_ENDPOINTS).toEqual({
      authorization: "https://accounts.google.com/o/oauth2/v2/auth",
      token: "https://oauth2.googleapis.com/token",
      userInfo: "https://openidconnect.googleapis.com/v1/userinfo",
    });
    expect(googleIntegrationScopes("google_calendar")).toEqual(CALENDAR_SCOPES);
    expect(googleIntegrationScopes("google_sheets")).toEqual(SHEETS_SCOPES);
  });

  test("starts the dedicated integration flow with S256, offline consent and the exact registered callback", async () => {
    const scope = await newScope("Google start");

    const authorization = await startGoogleIntegrationOAuth(
      scope,
      "google_calendar",
    );
    const url = new URL(authorization);

    expect(url.origin + url.pathname).toBe(
      GOOGLE_OAUTH_ENDPOINTS.authorization,
    );
    expect(url.searchParams.get("client_id")).toBe("google-integration-client");
    expect(url.searchParams.get("redirect_uri")).toBe(CALLBACK);
    expect(url.searchParams.getAll("scope")).toEqual([
      CALENDAR_SCOPES.join(" "),
    ]);
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(url.searchParams.get("include_granted_scopes")).toBe("true");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")).toMatch(
      /^[A-Za-z0-9_-]{43}$/,
    );
  });

  test("without the platform client the integration is unavailable, whatever Better Auth sign-in has", async () => {
    vi.stubEnv("GOOGLE_INTEGRATION_CLIENT_ID", "");
    vi.stubEnv("GOOGLE_CLIENT_ID", "better-auth-client");
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "better-auth-secret");
    const scope = await bareScope("Google config separation");
    vi.spyOn(console, "warn").mockImplementation(() => {});

    await expect(
      startGoogleIntegrationOAuth(scope, "google_calendar"),
    ).rejects.toMatchObject({ code: "configuration" });
  });

  test("requires a workspace manager before creating authorization state", async () => {
    const scope = await newScope("Google member start");

    await expect(
      startGoogleIntegrationOAuth(
        { ...scope, role: "member" },
        "google_calendar",
      ),
    ).rejects.toMatchObject({ code: "invalid_connection" });
    const states = await withOrg(scope.organizationId, (tx) =>
      tx.select({ id: integrationOAuthStates.id }).from(integrationOAuthStates),
    );
    expect(states).toEqual([]);
  });
});

describe("Google platform client", () => {
  test("every workspace uses the platform client; state stays bound to its own workspace", async () => {
    const a = await newScope("Google tenant A");
    const b = await bareScope("Google tenant B");

    const urlA = new URL(
      await startGoogleIntegrationOAuth(a, "google_calendar"),
    );
    const urlB = new URL(
      await startGoogleIntegrationOAuth(b, "google_calendar"),
    );
    expect(urlA.searchParams.get("client_id")).toBe(
      "google-integration-client",
    );
    expect(urlB.searchParams.get("client_id")).toBe(
      "google-integration-client",
    );

    const boundary = fakeBoundary();
    await completeGoogleIntegrationOAuth(
      b,
      `${CALLBACK}?code=c&state=${urlB.searchParams.get("state")}`,
      boundary,
    );
    expect(boundary.exchangeCode).toHaveBeenCalledWith(
      expect.objectContaining({
        clientId: "google-integration-client",
        clientSecret: "google-integration-secret",
      }),
    );
    // Another workspace cannot redeem tenant A's state.
    await expect(
      completeGoogleIntegrationOAuth(
        b,
        `${CALLBACK}?code=c&state=${urlA.searchParams.get("state")}`,
        fakeBoundary(),
      ),
    ).rejects.toMatchObject({ code: "invalid_state" });
  });

  test("the redirect URI can be overridden by the operator", async () => {
    vi.stubEnv(
      "GOOGLE_INTEGRATION_REDIRECT_URI",
      "https://other.example.test/api/integrations/google/callback",
    );
    const url = new URL(
      await startGoogleIntegrationOAuth(
        await newScope("Override"),
        "google_sheets",
      ),
    );
    expect(url.searchParams.get("redirect_uri")).toBe(
      "https://other.example.test/api/integrations/google/callback",
    );
  });
});

describe("Google OAuth callback", () => {
  test("binds state, validates granted scopes and identity, and stores only encrypted OAuth tokens", async () => {
    const scope = await newScope("Google callback");
    const authorization = new URL(
      await startGoogleIntegrationOAuth(scope, "google_calendar"),
    );
    const boundary = fakeBoundary();
    const callback =
      `${CALLBACK}?code=authorization-code&state=` +
      encodeURIComponent(authorization.searchParams.get("state")!);

    const result = await completeGoogleIntegrationOAuth(
      scope,
      callback,
      boundary,
      new Date("2026-12-01T00:00:00.000Z"),
    );

    expect(result).toEqual({
      provider: "google_calendar",
      connectionId: expect.any(String),
    });
    expect(boundary.exchangeCode).toHaveBeenCalledWith({
      clientId: "google-integration-client",
      clientSecret: "google-integration-secret",
      code: "authorization-code",
      codeVerifier: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      redirectUri: CALLBACK,
    });
    expect(boundary.getUserInfo).toHaveBeenCalledWith("access-secret");

    const [connection] = await withOrg(scope.organizationId, (tx) =>
      tx
        .select()
        .from(integrations)
        .where(eq(integrations.id, result.connectionId)),
    );
    expect(connection).toMatchObject({
      provider: "google_calendar",
      connectionStatus: "connected",
      providerAccountId: "google-account-123",
      grantedScopes: CALENDAR_SCOPES,
      createdBy: scope.userId,
    });
    const [credential] = await withOrg(scope.organizationId, (tx) =>
      tx
        .select()
        .from(integrationCredentials)
        .where(eq(integrationCredentials.integrationId, result.connectionId)),
    );
    expect(credential).toMatchObject({
      credentialKind: "oauth_tokens",
      credentialState: "ready",
    });
    expect(credential!.secret).not.toContain("access-secret");
    expect(credential!.secret).not.toContain("refresh-secret");
    expect(
      openOAuthTokenBundle(credential!.secret, result.connectionId),
    ).toEqual({
      version: 1,
      accessToken: "access-secret",
      refreshToken: "refresh-secret",
      expiresAt: "2026-12-01T01:00:00.000Z",
      scopes: CALENDAR_SCOPES,
    });
  });

  test("refuses reduced grants before saving a connection", async () => {
    const scope = await newScope("Google reduced scopes");
    const authorization = new URL(
      await startGoogleIntegrationOAuth(scope, "google_calendar"),
    );
    const boundary = fakeBoundary([
      "https://www.googleapis.com/auth/calendar.events",
      "openid",
      "email",
    ]);

    await expect(
      completeGoogleIntegrationOAuth(
        scope,
        `${CALLBACK}?code=x&state=${authorization.searchParams.get("state")}`,
        boundary,
      ),
    ).rejects.toMatchObject({ code: "insufficient_scope" });
    const rows = await withOrg(scope.organizationId, (tx) =>
      tx.select({ id: integrations.id }).from(integrations),
    );
    expect(rows).toEqual([]);
    expect(boundary.getUserInfo).not.toHaveBeenCalled();
  });

  test("refuses an unverified or incomplete provider account identity", async () => {
    const scope = await newScope("Google identity");
    const authorization = new URL(
      await startGoogleIntegrationOAuth(scope, "google_sheets"),
    );
    const boundary = fakeBoundary(SHEETS_SCOPES);
    boundary.getUserInfo = vi.fn(async () => ({
      sub: "google-account-123",
      email: "customer@example.com",
      email_verified: false,
    }));

    await expect(
      completeGoogleIntegrationOAuth(
        scope,
        `${CALLBACK}?code=x&state=${authorization.searchParams.get("state")}`,
        boundary,
      ),
    ).rejects.toMatchObject({ code: "invalid_credential" });
    const rows = await withOrg(scope.organizationId, (tx) =>
      tx.select({ id: integrations.id }).from(integrations),
    );
    expect(rows).toEqual([]);
  });

  test("rejects reconnecting a different Google subject without replacing identity or tokens", async () => {
    const scope = await newScope("Google changed subject");
    const firstAuthorization = new URL(
      await startGoogleIntegrationOAuth(scope, "google_calendar"),
    );
    const first = await completeGoogleIntegrationOAuth(
      scope,
      `${CALLBACK}?code=first&state=${firstAuthorization.searchParams.get("state")}`,
      fakeBoundary(),
    );
    const secondAuthorization = new URL(
      await startGoogleIntegrationOAuth(scope, "google_calendar"),
    );
    const changedAccount = fakeBoundary();
    changedAccount.getUserInfo = vi.fn(async () => ({
      sub: "different-google-account",
      email: "different@example.com",
      email_verified: true,
    }));

    await expect(
      completeGoogleIntegrationOAuth(
        scope,
        `${CALLBACK}?code=second&state=${secondAuthorization.searchParams.get("state")}`,
        changedAccount,
      ),
    ).rejects.toMatchObject({ code: "invalid_connection" });

    const [connection] = await withOrg(scope.organizationId, (tx) =>
      tx
        .select()
        .from(integrations)
        .where(eq(integrations.id, first.connectionId)),
    );
    const [credential] = await withOrg(scope.organizationId, (tx) =>
      tx
        .select()
        .from(integrationCredentials)
        .where(eq(integrationCredentials.integrationId, first.connectionId)),
    );
    expect(connection).toMatchObject({
      providerAccountId: "google-account-123",
      grantedScopes: CALENDAR_SCOPES,
    });
    expect(
      openOAuthTokenBundle(credential!.secret, first.connectionId),
    ).toMatchObject({
      accessToken: "access-secret",
      refreshToken: "refresh-secret",
      scopes: CALENDAR_SCOPES,
    });
  });

  test("keeps connection identity and scopes unchanged when credential encryption fails", async () => {
    const scope = await newScope("Google atomic callback");
    const credentialsKey = process.env.CREDENTIALS_KEY!;
    const firstAuthorization = new URL(
      await startGoogleIntegrationOAuth(scope, "google_calendar"),
    );
    const first = await completeGoogleIntegrationOAuth(
      scope,
      `${CALLBACK}?code=first&state=${firstAuthorization.searchParams.get("state")}`,
      fakeBoundary(),
    );
    const secondAuthorization = new URL(
      await startGoogleIntegrationOAuth(scope, "google_calendar"),
    );
    const extraScope =
      "https://www.googleapis.com/auth/calendar.calendarlist.readonly";
    vi.stubEnv("CREDENTIALS_KEY", "invalid");

    await expect(
      completeGoogleIntegrationOAuth(
        scope,
        `${CALLBACK}?code=second&state=${secondAuthorization.searchParams.get("state")}`,
        fakeBoundary([...CALENDAR_SCOPES, extraScope]),
      ),
    ).rejects.toBeDefined();
    vi.stubEnv("CREDENTIALS_KEY", credentialsKey);

    const [connection] = await withOrg(scope.organizationId, (tx) =>
      tx
        .select()
        .from(integrations)
        .where(eq(integrations.id, first.connectionId)),
    );
    const [credential] = await withOrg(scope.organizationId, (tx) =>
      tx
        .select()
        .from(integrationCredentials)
        .where(eq(integrationCredentials.integrationId, first.connectionId)),
    );
    expect(connection).toMatchObject({
      providerAccountId: "google-account-123",
      grantedScopes: CALENDAR_SCOPES,
    });
    expect(
      openOAuthTokenBundle(credential!.secret, first.connectionId),
    ).toMatchObject({
      scopes: CALENDAR_SCOPES,
      accessToken: "access-secret",
    });
  });

  test("serializes concurrent same-account callbacks as complete connection generations", async () => {
    const scope = await newScope("Google concurrent callbacks");
    const firstAuthorization = new URL(
      await startGoogleIntegrationOAuth(scope, "google_calendar"),
    );
    const secondAuthorization = new URL(
      await startGoogleIntegrationOAuth(scope, "google_calendar"),
    );
    const extendedScopes = [
      ...CALENDAR_SCOPES,
      "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
    ];
    const boundary = (
      accessToken: string,
      scopes: string[],
    ): GoogleOAuthBoundary => ({
      exchangeCode: vi.fn(async () => ({
        access_token: accessToken,
        refresh_token: `refresh-${accessToken}`,
        expires_in: 3600,
        scope: scopes.join(" "),
        token_type: "Bearer",
      })),
      getUserInfo: vi.fn(async () => ({
        sub: "google-account-123",
        email: "customer@example.com",
        email_verified: true,
      })),
    });

    const results = await Promise.all([
      completeGoogleIntegrationOAuth(
        scope,
        `${CALLBACK}?code=first&state=${firstAuthorization.searchParams.get("state")}`,
        boundary("first-access", CALENDAR_SCOPES),
      ),
      completeGoogleIntegrationOAuth(
        scope,
        `${CALLBACK}?code=second&state=${secondAuthorization.searchParams.get("state")}`,
        boundary("second-access", extendedScopes),
      ),
    ]);

    expect(results[0]!.connectionId).toBe(results[1]!.connectionId);
    const [connection] = await withOrg(scope.organizationId, (tx) =>
      tx
        .select()
        .from(integrations)
        .where(eq(integrations.id, results[0]!.connectionId)),
    );
    const [credential] = await withOrg(scope.organizationId, (tx) =>
      tx
        .select()
        .from(integrationCredentials)
        .where(
          eq(integrationCredentials.integrationId, results[0]!.connectionId),
        ),
    );
    const bundle = openOAuthTokenBundle(
      credential!.secret,
      results[0]!.connectionId,
    );
    expect([
      { accessToken: "first-access", scopes: CALENDAR_SCOPES },
      { accessToken: "second-access", scopes: extendedScopes },
    ]).toContainEqual({
      accessToken: bundle!.accessToken,
      scopes: connection!.grantedScopes,
    });
    expect(bundle!.scopes).toEqual(connection!.grantedScopes);
  });
});

describe("Google OAuth routes", () => {
  test("start redirects only to the configured Google integration authorization endpoint", async () => {
    const scope = await newScope("Google start route");
    vi.mocked(requireOrg).mockResolvedValue(scope);

    const response = await googleStart(
      new NextRequest(
        "https://app.example.test/api/integrations/google/start?provider=google_sheets",
      ),
    );
    const redirect = new URL(response.headers.get("location")!);

    expect(response.status).toBe(307);
    expect(redirect.origin + redirect.pathname).toBe(
      GOOGLE_OAUTH_ENDPOINTS.authorization,
    );
    expect(redirect.searchParams.get("scope")).toBe(SHEETS_SCOPES.join(" "));
  });

  test("member start is denied before OAuth state is created", async () => {
    const scope = await newScope("Google member start route");
    vi.mocked(requireOrg).mockResolvedValue({ ...scope, role: "member" });

    const response = await googleStart(
      new NextRequest(
        "https://app.example.test/api/integrations/google/start?provider=google_sheets",
      ),
    );

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "https://app.example.test/integrations?oauth=google_reconnect",
    );
    const states = await withOrg(scope.organizationId, (tx) =>
      tx.select({ id: integrationOAuthStates.id }).from(integrationOAuthStates),
    );
    expect(states).toEqual([]);
  });

  test("callback returns a sanitized result and never reflects tokens or provider errors", async () => {
    const scope = await newScope("Google callback route");
    vi.mocked(requireOrg).mockResolvedValue(scope);
    const start = await googleStart(
      new NextRequest(
        "https://app.example.test/api/integrations/google/start?provider=google_sheets",
      ),
    );
    const authorization = new URL(start.headers.get("location")!);
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = new URL(String(input instanceof Request ? input.url : input));
      if (url.href === GOOGLE_OAUTH_ENDPOINTS.token) {
        return Response.json({
          access_token: "route-access-secret",
          refresh_token: "route-refresh-secret",
          expires_in: 3600,
          scope: SHEETS_SCOPES.join(" "),
          token_type: "Bearer",
        });
      }
      if (url.href === GOOGLE_OAUTH_ENDPOINTS.userInfo) {
        return Response.json({
          sub: "google-route-account",
          email: "route@example.com",
          email_verified: true,
        });
      }
      throw new Error("Unexpected route fetch");
    });

    const response = await googleCallback(
      new NextRequest(
        `${CALLBACK}?code=route-code&state=${authorization.searchParams.get("state")}`,
      ),
    );
    const output = `${response.headers.get("location")}\n${await response.text()}`;

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "https://app.example.test/integrations?oauth=google_connected",
    );
    expect(output).not.toContain("route-access-secret");
    expect(output).not.toContain("route-refresh-secret");
    expect(output).not.toContain("route-code");
  });

  test("callback uses a generic reconnect result for invalid state and never calls Google", async () => {
    const scope = await newScope("Google invalid callback route");
    vi.mocked(requireOrg).mockResolvedValue(scope);
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("must not be called"));

    const response = await googleCallback(
      new NextRequest(`${CALLBACK}?code=x&state=forged`),
    );

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "https://app.example.test/integrations?oauth=google_reconnect",
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  test("callback redirects a declined consent friendly, storing and calling nothing", async () => {
    const scope = await newScope("Google denied route");
    vi.mocked(requireOrg).mockResolvedValue(scope);
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("must not be called"));

    const response = await googleCallback(
      new NextRequest(`${CALLBACK}?error=access_denied&state=whatever`),
    );

    expect(response.headers.get("location")).toBe(
      "https://app.example.test/integrations?oauth=google_denied",
    );
    expect(fetch).not.toHaveBeenCalled();
    const rows = await withOrg(scope.organizationId, (tx) =>
      tx.select({ id: integrations.id }).from(integrations),
    );
    expect(rows).toEqual([]);
  });

  describe("behind a tunnel (server sees localhost, public base has a trailing slash)", () => {
    const PUBLIC = "https://x.ngrok-free.dev";
    const LOCAL_CB = "http://localhost:3000/api/integrations/google/callback";

    function fakeGoogle(tokenResponse?: () => Response) {
      const sentRedirects: string[] = [];
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url === GOOGLE_OAUTH_ENDPOINTS.token) {
          sentRedirects.push(
            new URLSearchParams(String(init?.body)).get("redirect_uri")!,
          );
          return (
            tokenResponse?.() ??
            Response.json({
              access_token: "tunnel-access-secret",
              refresh_token: "tunnel-refresh-secret",
              expires_in: 3600,
              scope: SHEETS_SCOPES.join(" "),
              token_type: "Bearer",
            })
          );
        }
        if (url === GOOGLE_OAUTH_ENDPOINTS.userInfo)
          return Response.json({
            sub: "google-tunnel-account",
            email: "tunnel@example.com",
            email_verified: true,
          });
        throw new Error("Unexpected route fetch");
      });
      return sentRedirects;
    }

    async function startThroughTunnel(name: string) {
      const scope = await newScope(name);
      vi.mocked(requireOrg).mockResolvedValue(scope);
      const start = await googleStart(
        new NextRequest(
          "http://localhost:3000/api/integrations/google/start?provider=google_sheets",
        ),
      );
      return new URL(start.headers.get("location")!);
    }

    beforeEach(() => {
      vi.stubEnv("BETTER_AUTH_URL", `${PUBLIC}/`);
      // As in the reported .env (trailing slash added to prove normalisation). The no-override path
      // (appBaseUrl + fixed path) shares oauthRedirectUri with Zoho and is covered in zoho.test.ts.
      vi.stubEnv(
        "GOOGLE_INTEGRATION_REDIRECT_URI",
        `${PUBLIC}/api/integrations/google/callback/`,
      );
    });

    test("completes, and redirect_uri at start equals the one at token exchange with no '//'", async () => {
      const authorization = await startThroughTunnel("Google tunnel");
      const sent = fakeGoogle();
      const response = await googleCallback(
        new NextRequest(
          `${LOCAL_CB}?code=tunnel-code&state=${authorization.searchParams.get("state")}&scope=x`,
        ),
      );

      const expected = `${PUBLIC}/api/integrations/google/callback`;
      expect(authorization.searchParams.get("redirect_uri")).toBe(expected);
      expect(sent).toEqual([expected]);
      expect(response.headers.get("location")).toBe(
        `${PUBLIC}/integrations?oauth=google_connected`,
      );
    });

    test("the GOOGLE_INTEGRATION_REDIRECT_URI override is used at start and token exchange", async () => {
      const override =
        "https://other.ngrok-free.dev/api/integrations/google/callback";
      vi.stubEnv("GOOGLE_INTEGRATION_REDIRECT_URI", `${override}/`);
      const authorization = await startThroughTunnel("Google tunnel override");
      const sent = fakeGoogle();
      const response = await googleCallback(
        new NextRequest(
          `${LOCAL_CB}?code=c&state=${authorization.searchParams.get("state")}`,
        ),
      );

      expect(authorization.searchParams.get("redirect_uri")).toBe(override);
      expect(sent).toEqual([override]);
      expect(response.headers.get("location")).toBe(
        `${PUBLIC}/integrations?oauth=google_connected`,
      );
    });

    test("forged state and other paths are still rejected, and failures go to the public base", async () => {
      const authorization = await startThroughTunnel("Google tunnel forged");
      const state = authorization.searchParams.get("state")!;
      const fetch = vi
        .spyOn(globalThis, "fetch")
        .mockRejectedValue(new Error("must not be called"));

      const forged = await googleCallback(
        new NextRequest(`${LOCAL_CB}?code=x&state=forged`),
      );
      const otherPath = await googleCallback(
        new NextRequest(
          `http://localhost:3000/api/integrations/zoho/callback?code=x&state=${state}`,
        ),
      );

      for (const response of [forged, otherPath])
        expect(response.headers.get("location")).toBe(
          `${PUBLIC}/integrations?oauth=google_reconnect`,
        );
      expect(fetch).not.toHaveBeenCalled();
    });

    test("a failed token exchange logs one safe line with Google's error name", async () => {
      const authorization = await startThroughTunnel("Google tunnel log");
      fakeGoogle(() =>
        Response.json(
          { error: "redirect_uri_mismatch", error_description: "Bad" },
          { status: 400 },
        ),
      );
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

      const response = await googleCallback(
        new NextRequest(
          `${LOCAL_CB}?code=log-code&state=${authorization.searchParams.get("state")}`,
        ),
      );

      expect(response.headers.get("location")).toBe(
        `${PUBLIC}/integrations?oauth=google_reconnect`,
      );
      expect(warn).toHaveBeenCalledTimes(1);
      const line = String(warn.mock.calls[0]![0]);
      expect(line).toBe(
        "Google OAuth callback failed: invalid_credential token_exchange_failed status=400 error=redirect_uri_mismatch",
      );
      expect(line).not.toContain("log-code");
      expect(line).not.toContain(authorization.searchParams.get("state")!);
    });
  });

  test("member callback is denied before state use or token exchange", async () => {
    const scope = await newScope("Google member callback route");
    const authorization = new URL(
      await startGoogleIntegrationOAuth(scope, "google_sheets"),
    );
    vi.mocked(requireOrg).mockResolvedValue({ ...scope, role: "member" });
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("must not be called"));

    const response = await googleCallback(
      new NextRequest(
        `${CALLBACK}?code=member-code&state=${authorization.searchParams.get("state")}`,
      ),
    );

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "https://app.example.test/integrations?oauth=google_reconnect",
    );
    expect(fetch).not.toHaveBeenCalled();
    const states = await withOrg(scope.organizationId, (tx) =>
      tx.select({ id: integrationOAuthStates.id }).from(integrationOAuthStates),
    );
    expect(states).toHaveLength(1);
  });
});

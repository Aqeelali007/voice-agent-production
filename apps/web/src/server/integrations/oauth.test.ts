import { randomBytes } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { db } from "@/db";
import { integrationCredentials, integrations, users } from "@/db/schema";
import {
  assertOAuthCallbackUrl,
  beginOAuthAuthorization,
  OAuthSecurityError,
  publicOAuthCallback,
  consumeOAuthAuthorization,
  integrationOAuthConfig,
  loadOAuthCredential,
  replaceOAuthCredential,
  rotateOAuthCredential,
  validateOAuthScopes,
} from "@/server/integrations/oauth";
import {
  deleteIntegration,
  runIntegration,
  saveIntegration,
} from "@/server/integrations/integrations";
import { saveOAuthClient } from "@/server/integrations/oauth-clients";
import { openOAuthTokenBundle } from "@/server/integrations/secrets";
import { startingOrganization } from "@/server/organizations";
import { withOrg } from "@/server/tenancy";

const REDIRECT_URI =
  "https://app.example.test/api/integrations/google/callback";
const SCOPES = [
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/calendar.readonly",
];

beforeEach(() => {
  vi.stubEnv("CREDENTIALS_KEY", randomBytes(32).toString("base64"));
  vi.stubEnv("BETTER_AUTH_URL", "https://app.example.test");
  vi.stubEnv("GOOGLE_INTEGRATION_CLIENT_ID", "integration-google-client");
  vi.stubEnv("GOOGLE_INTEGRATION_CLIENT_SECRET", "integration-google-secret");
  // Pinned: an empty value would fall back to the developer's repo-root .env (env() reads it too).
  vi.stubEnv("GOOGLE_INTEGRATION_REDIRECT_URI", REDIRECT_URI);
});
afterEach(() => vi.unstubAllEnvs());

describe("publicOAuthCallback (behind a proxy or tunnel)", () => {
  test("puts the configured public origin on the request's path and query, with no '//'", () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://x.ngrok-free.dev/");
    const callback = publicOAuthCallback(
      "zoho_crm",
      "http://localhost:3000/api/integrations/zoho/callback?code=c&state=s",
    );
    expect(callback).toBe(
      "https://x.ngrok-free.dev/api/integrations/zoho/callback?code=c&state=s",
    );
    // A different path keeps that path, so assertOAuthCallbackUrl still refuses it.
    const other = publicOAuthCallback(
      "zoho_crm",
      "http://localhost:3000//evil.example/x?state=s",
    );
    expect(new URL(other).origin).toBe("https://x.ngrok-free.dev");
    expect(() =>
      assertOAuthCallbackUrl(
        other,
        "https://x.ngrok-free.dev/api/integrations/zoho/callback",
      ),
    ).toThrow(OAuthSecurityError);
  });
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

/** A workspace that has saved its own Zoho OAuth app (Google uses the platform client from env). */
async function newScope(name: string) {
  const scope = await bareScope(name);
  await saveOAuthClient(scope, "zoho_crm", {
    clientId: "integration-zoho-client",
    clientSecret: "integration-zoho-secret",
    region: "in",
  });
  return scope;
}

async function newConnection(
  organizationId: string,
  provider = "google_calendar",
) {
  const [row] = await withOrg(organizationId, (tx) =>
    tx
      .insert(integrations)
      .values({
        organizationId,
        name: "Calendar",
        provider,
        method: "GET",
        url: "https://integration.example.test",
      })
      .returning(),
  );
  return row!;
}

describe("OAuth configuration and scopes", () => {
  test("Google needs the platform env, never Better Auth sign-in credentials; Zoho needs a saved workspace client", async () => {
    vi.stubEnv("GOOGLE_INTEGRATION_CLIENT_ID", "");
    vi.stubEnv("GOOGLE_CLIENT_ID", "better-auth-google-client");
    const scope = await bareScope("No client");

    expect(
      await integrationOAuthConfig(scope, "google_calendar"),
    ).toBeUndefined();
    expect(await integrationOAuthConfig(scope, "zoho_crm")).toBeUndefined();
    expect(await integrationOAuthConfig(scope, "custom_api")).toBeUndefined();
    await expect(
      beginOAuthAuthorization(scope, "google_calendar", SCOPES),
    ).rejects.toMatchObject({ code: "configuration" });
  });

  test("returns the platform Google client and the workspace's own Zoho client with derived redirect URIs", async () => {
    const scope = await newScope("Own client");
    expect(await integrationOAuthConfig(scope, "google_calendar")).toEqual({
      clientId: "integration-google-client",
      clientSecret: "integration-google-secret",
      region: undefined,
      redirectUri: REDIRECT_URI,
    });
    expect(await integrationOAuthConfig(scope, "zoho_crm")).toMatchObject({
      clientId: "integration-zoho-client",
      region: "in",
      redirectUri: "https://app.example.test/api/integrations/zoho/callback",
    });
  });

  test("requires every requested scope without accepting provider-adjacent strings", () => {
    expect(validateOAuthScopes(SCOPES, SCOPES)).toEqual({ ok: true });
    expect(validateOAuthScopes([SCOPES[0]!], SCOPES)).toMatchObject({
      ok: false,
      missing: [SCOPES[1]],
    });
    expect(validateOAuthScopes(`${SCOPES[0]} ${SCOPES[1]}`, SCOPES)).toEqual({
      ok: true,
    });
  });
});

describe("OAuth authorization state", () => {
  test("creates random S256 state without exposing the PKCE verifier", async () => {
    const scope = await newScope("OAuth state");
    const started = await beginOAuthAuthorization(
      scope,
      "google_calendar",
      SCOPES,
    );

    expect(started.state).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(started.codeChallenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(started.codeChallengeMethod).toBe("S256");
    expect(started.redirectUri).toBe(REDIRECT_URI);
    expect(started).not.toHaveProperty("verifier");
    expect(JSON.stringify(started)).not.toContain("code_verifier");
  });

  test("atomically consumes state once only and binds workspace, user, provider, and exact callback", async () => {
    const scope = await newScope("Bound OAuth state");
    const other = await newScope("Other OAuth state");
    const started = await beginOAuthAuthorization(
      scope,
      "google_calendar",
      SCOPES,
    );
    const callback = `${REDIRECT_URI}?code=provider-code&state=${started.state}`;

    await expect(
      consumeOAuthAuthorization(
        other,
        "google_calendar",
        started.state,
        callback,
      ),
    ).rejects.toMatchObject({ code: "invalid_state" });
    await expect(
      consumeOAuthAuthorization(
        { ...scope, userId: other.userId },
        "google_calendar",
        started.state,
        callback,
      ),
    ).rejects.toMatchObject({ code: "invalid_state" });
    await expect(
      consumeOAuthAuthorization(
        scope,
        "google_sheets",
        started.state,
        callback,
      ),
    ).rejects.toMatchObject({ code: "invalid_state" });
    await expect(
      consumeOAuthAuthorization(
        scope,
        "google_calendar",
        started.state,
        callback.replace("/google/callback", "/attacker/callback"),
      ),
    ).rejects.toMatchObject({ code: "invalid_callback" });
    await expect(
      consumeOAuthAuthorization(
        scope,
        "google_calendar",
        started.state,
        `${REDIRECT_URI}?code=provider-code&state=not-the-issued-state`,
      ),
    ).rejects.toMatchObject({ code: "invalid_state" });

    const consumed = await consumeOAuthAuthorization(
      scope,
      "google_calendar",
      started.state,
      callback,
    );
    expect(consumed.verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(consumed.requestedScopes).toEqual(SCOPES);
    await expect(
      consumeOAuthAuthorization(
        scope,
        "google_calendar",
        started.state,
        callback,
      ),
    ).rejects.toMatchObject({ code: "invalid_state" });
  });

  test("refuses forged and expired state with a generic user-safe error", async () => {
    const scope = await newScope("Expired OAuth state");
    const now = Date.parse("2026-01-01T00:00:00.000Z");
    const started = await beginOAuthAuthorization(
      scope,
      "google_calendar",
      SCOPES,
      { now, ttlMs: 100 },
    );
    const callback = `${REDIRECT_URI}?code=x&state=${started.state}`;

    await expect(
      consumeOAuthAuthorization(
        scope,
        "google_calendar",
        `${started.state}x`,
        callback,
        now + 1,
      ),
    ).rejects.toMatchObject({
      code: "invalid_state",
      userMessage:
        "This connection request is invalid or expired. Please start again.",
    });
    await expect(
      consumeOAuthAuthorization(
        scope,
        "google_calendar",
        started.state,
        callback,
        now + 101,
      ),
    ).rejects.toMatchObject({ code: "invalid_state" });
  });
});

describe("encrypted OAuth credential lifecycle", () => {
  test("replaces and rotates the typed bundle while preserving omitted refresh credentials and scopes", async () => {
    const scope = await newScope("OAuth tokens");
    const connection = await newConnection(scope.organizationId);
    const first = {
      accessToken: "access-one",
      refreshToken: "refresh-one",
      expiresAt: "2026-01-01T01:00:00.000Z",
      scopes: SCOPES,
    };
    await replaceOAuthCredential(
      scope,
      connection.id,
      "google_calendar",
      first,
    );

    const [stored] = await withOrg(scope.organizationId, (tx) =>
      tx
        .select()
        .from(integrationCredentials)
        .where(eq(integrationCredentials.integrationId, connection.id)),
    );
    expect(stored).toMatchObject({
      credentialKind: "oauth_tokens",
      credentialState: "ready",
    });
    expect(stored!.secret).not.toContain("access-one");
    expect(openOAuthTokenBundle(stored!.secret, connection.id)).toEqual({
      version: 1,
      ...first,
    });

    const rotated = await rotateOAuthCredential(
      scope,
      connection.id,
      "google_calendar",
      {
        accessToken: "access-two",
        expiresIn: 3600,
      },
      new Date("2026-01-01T00:00:00.000Z"),
    );
    expect(rotated).toMatchObject({
      accessToken: "access-two",
      refreshToken: "refresh-one",
      expiresAt: "2026-01-01T01:00:00.000Z",
      scopes: SCOPES,
    });
    expect(await loadOAuthCredential(scope, connection.id)).toMatchObject({
      accessToken: "access-two",
      refreshToken: "refresh-one",
    });
  });

  test("refuses Custom API credentials and wrong-provider replacement", async () => {
    const scope = await newScope("Credential compatibility");
    const custom = await newConnection(scope.organizationId, "custom_api");
    await withOrg(scope.organizationId, (tx) =>
      tx.insert(integrationCredentials).values({
        organizationId: scope.organizationId,
        integrationId: custom.id,
        secret: "legacy.custom.secret",
      }),
    );

    expect(await loadOAuthCredential(scope, custom.id)).toBeUndefined();
    await expect(
      replaceOAuthCredential(scope, custom.id, "google_calendar", {
        accessToken: "not-for-custom",
        refreshToken: null,
        expiresAt: null,
        scopes: SCOPES,
      }),
    ).rejects.toMatchObject({ code: "invalid_connection" });
  });

  test("never sends the OAuth JSON bundle through the Custom API credential path", async () => {
    const scope = await newScope("OAuth dispatch compatibility");
    const connection = await newConnection(scope.organizationId);
    await replaceOAuthCredential(scope, connection.id, "google_calendar", {
      accessToken: "oauth-access",
      refreshToken: "oauth-refresh",
      expiresAt: null,
      scopes: SCOPES,
    });
    await withOrg(scope.organizationId, (tx) =>
      tx
        .update(integrations)
        .set({ auth: "bearer" })
        .where(eq(integrations.id, connection.id)),
    );

    await expect(
      runIntegration(scope, connection.id, { lead: "example" }),
    ).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining("provider integration"),
    });
    await expect(
      saveIntegration(scope, connection.id, {
        name: "Overwrite attempt",
        method: "POST",
        url: "https://attacker.example.test",
        auth: "none",
      }),
    ).resolves.toEqual({
      error: "This connection is managed by its provider setup.",
    });
    await expect(deleteIntegration(scope, connection.id)).resolves.toBe(false);
  });
});

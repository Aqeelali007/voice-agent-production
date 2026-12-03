import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { integrations } from "@/db/schema";
import { getIntegrationProvider } from "@/server/integrations/catalog";
import {
  beginOAuthAuthorization,
  consumeOAuthAuthorization,
  integrationOAuthConfig,
  OAuthSecurityError,
  replaceOAuthCredentialInTransaction,
  validateOAuthScopes,
} from "@/server/integrations/oauth";
import { type OrgScope, withOrg } from "@/server/tenancy";
import { canManage } from "@/server/workspace";

type GoogleIntegrationProvider = "google_calendar" | "google_sheets";

// Verified from Google's current OAuth, Calendar, Sheets, and OpenID Connect docs:
// https://developers.google.com/identity/protocols/oauth2/web-server
// https://developers.google.com/workspace/calendar/api/auth
// https://developers.google.com/workspace/sheets/api/scopes
// https://developers.google.com/identity/openid-connect/openid-connect
export const GOOGLE_OAUTH_ENDPOINTS = Object.freeze({
  authorization: "https://accounts.google.com/o/oauth2/v2/auth",
  token: "https://oauth2.googleapis.com/token",
  userInfo: "https://openidconnect.googleapis.com/v1/userinfo",
});

const GOOGLE_IDENTITY_SCOPES = ["openid", "email"] as const;
const GOOGLE_PROVIDERS = ["google_calendar", "google_sheets"] as const;

function requireGoogleManager(scope: OrgScope) {
  if (!canManage(scope)) throw new OAuthSecurityError("invalid_connection");
}

function googleProvider(value: string): GoogleIntegrationProvider {
  if (value !== "google_calendar" && value !== "google_sheets")
    throw new OAuthSecurityError("invalid_connection");
  return value;
}

export function googleIntegrationScopes(providerValue: string) {
  const provider = googleProvider(providerValue);
  const actionScopes = getIntegrationProvider(provider).actions.flatMap(
    (action) => [...action.requiredScopes],
  );
  return [...new Set([...actionScopes, ...GOOGLE_IDENTITY_SCOPES])];
}

export async function startGoogleIntegrationOAuth(
  scope: OrgScope,
  providerValue: string,
) {
  requireGoogleManager(scope);
  const provider = googleProvider(providerValue);
  const config = await integrationOAuthConfig(scope, provider);
  if (!config) {
    console.warn(
      "Google integrations are unavailable: set GOOGLE_INTEGRATION_CLIENT_ID and GOOGLE_INTEGRATION_CLIENT_SECRET.",
    );
    throw new OAuthSecurityError("configuration");
  }
  const started = await beginOAuthAuthorization(
    scope,
    provider,
    googleIntegrationScopes(provider),
  );
  const authorization = new URL(GOOGLE_OAUTH_ENDPOINTS.authorization);
  authorization.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: started.redirectUri,
    response_type: "code",
    scope: started.requestedScopes.join(" "),
    state: started.state,
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    code_challenge: started.codeChallenge,
    code_challenge_method: started.codeChallengeMethod,
  }).toString();
  return authorization.toString();
}

export interface GoogleOAuthBoundary {
  exchangeCode(input: {
    clientId: string;
    clientSecret: string;
    code: string;
    codeVerifier: string;
    redirectUri: string;
  }): Promise<unknown>;
  getUserInfo(accessToken: string): Promise<unknown>;
}

const googleBoundary: GoogleOAuthBoundary = {
  async exchangeCode(input) {
    const response = await fetch(GOOGLE_OAUTH_ENDPOINTS.token, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        client_id: input.clientId,
        client_secret: input.clientSecret,
        code: input.code,
        code_verifier: input.codeVerifier,
        grant_type: "authorization_code",
        redirect_uri: input.redirectUri,
      }),
      cache: "no-store",
      redirect: "error",
    });
    if (!response.ok) {
      // Google's `error` is a fixed name (invalid_grant, redirect_uri_mismatch, ...); keep only that, never the body.
      const error = await response
        .json()
        .then((body) => String(body?.error ?? ""))
        .catch(() => "");
      throw new OAuthSecurityError(
        "invalid_credential",
        undefined,
        `token_exchange_failed status=${response.status}${/^[a-z_]{1,64}$/.test(error) ? ` error=${error}` : ""}`,
      );
    }
    try {
      return await response.json();
    } catch {
      throw new OAuthSecurityError("invalid_credential");
    }
  },
  async getUserInfo(accessToken) {
    const response = await fetch(GOOGLE_OAUTH_ENDPOINTS.userInfo, {
      headers: {
        accept: "application/json",
        authorization: `Bearer ${accessToken}`,
      },
      cache: "no-store",
      redirect: "error",
    });
    if (!response.ok) throw new OAuthSecurityError("invalid_credential");
    try {
      return await response.json();
    } catch {
      throw new OAuthSecurityError("invalid_credential");
    }
  },
};

const TokenResponse = z.object({
  access_token: z.string().trim().min(1).max(16_384),
  refresh_token: z.string().trim().min(1).max(16_384),
  expires_in: z.number().int().min(1).max(31_536_000),
  scope: z.string().trim().min(1).max(64_000),
  token_type: z
    .string()
    .trim()
    .refine((value) => value.toLowerCase() === "bearer"),
});
const UserInfo = z.object({
  sub: z.string().trim().min(1).max(500),
  email: z.email().max(500),
  email_verified: z.literal(true),
});

function oneCallbackValue(callback: URL, name: string) {
  const values = callback.searchParams.getAll(name);
  if (values.length !== 1 || !values[0])
    throw new OAuthSecurityError("invalid_callback");
  return values[0];
}

async function consumeGoogleAuthorization(
  scope: OrgScope,
  state: string,
  callback: string,
) {
  let failure: unknown;
  for (const provider of GOOGLE_PROVIDERS) {
    try {
      return {
        provider,
        ...(await consumeOAuthAuthorization(scope, provider, state, callback)),
      };
    } catch (error) {
      failure = error;
      if (
        !(error instanceof OAuthSecurityError) ||
        error.code !== "invalid_state"
      )
        throw error;
    }
  }
  throw failure;
}

async function markNeedsReconnect(
  scope: OrgScope,
  provider: GoogleIntegrationProvider,
  errorCode: string,
) {
  await withOrg(scope.organizationId, (tx) =>
    tx
      .update(integrations)
      .set({
        connectionStatus: "needs_reconnect",
        connectionErrorCode: errorCode,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(integrations.organizationId, scope.organizationId),
          eq(integrations.provider, provider),
        ),
      ),
  );
}

async function saveConnectedConnection(
  scope: OrgScope,
  provider: GoogleIntegrationProvider,
  providerAccountId: string,
  grantedScopes: string[],
  bundle: {
    accessToken: string;
    refreshToken: string;
    expiresAt: string;
    scopes: string[];
  },
  now: Date,
) {
  const name = getIntegrationProvider(provider).name;
  return withOrg(scope.organizationId, async (tx) => {
    let [connection] = await tx
      .select({
        id: integrations.id,
        providerAccountId: integrations.providerAccountId,
      })
      .from(integrations)
      .where(eq(integrations.provider, provider))
      .for("update");
    if (!connection) {
      await tx
        .insert(integrations)
        .values({
          id: crypto.randomUUID(),
          organizationId: scope.organizationId,
          name,
          provider,
          connectionStatus: "needs_reconnect",
          connectionSettings: {},
          lastConnectionCheckAt: now,
          method: "GET",
          url: "https://www.googleapis.com",
          auth: "none",
          createdBy: scope.userId,
        })
        .onConflictDoNothing();
      [connection] = await tx
        .select({
          id: integrations.id,
          providerAccountId: integrations.providerAccountId,
        })
        .from(integrations)
        .where(eq(integrations.provider, provider))
        .for("update");
    }
    if (!connection) throw new OAuthSecurityError("invalid_connection");
    if (
      connection.providerAccountId !== null &&
      connection.providerAccountId !== providerAccountId
    )
      throw new OAuthSecurityError("invalid_connection");

    await replaceOAuthCredentialInTransaction(
      tx,
      scope,
      connection.id,
      provider,
      bundle,
      now,
    );
    await tx
      .update(integrations)
      .set({
        connectionStatus: "connected",
        providerAccountId,
        grantedScopes,
        lastConnectionCheckAt: now,
        connectionErrorCode: null,
        updatedAt: now,
      })
      .where(eq(integrations.id, connection.id));
    return connection.id;
  });
}

export async function completeGoogleIntegrationOAuth(
  scope: OrgScope,
  callbackValue: string,
  boundary: GoogleOAuthBoundary = googleBoundary,
  now = new Date(),
) {
  requireGoogleManager(scope);
  let callback: URL;
  try {
    callback = new URL(callbackValue);
  } catch {
    throw new OAuthSecurityError("invalid_callback");
  }
  const state = oneCallbackValue(callback, "state");
  const code = oneCallbackValue(callback, "code");
  const consumed = await consumeGoogleAuthorization(
    scope,
    state,
    callbackValue,
  );
  const config = await integrationOAuthConfig(scope, consumed.provider);
  if (!config) throw new OAuthSecurityError("configuration");
  const requestedScopes = googleIntegrationScopes(consumed.provider);

  try {
    const tokenValue = await boundary.exchangeCode({
      clientId: config.clientId,
      clientSecret: config.clientSecret,
      code,
      codeVerifier: consumed.verifier,
      redirectUri: consumed.redirectUri,
    });
    const token = TokenResponse.safeParse(tokenValue);
    if (!token.success) throw new OAuthSecurityError("invalid_credential");
    // Google answers the "email" scope with its long userinfo name.
    const grantedScopes = [
      ...new Set(
        token.data.scope
          .split(/\s+/)
          .filter(Boolean)
          .map((granted) =>
            granted === "https://www.googleapis.com/auth/userinfo.email"
              ? "email"
              : granted,
          ),
      ),
    ];
    const scopes = validateOAuthScopes(grantedScopes, requestedScopes);
    if (!scopes.ok) throw scopes.error;

    const identity = UserInfo.safeParse(
      await boundary.getUserInfo(token.data.access_token),
    );
    if (!identity.success) throw new OAuthSecurityError("invalid_credential");
    const connectionId = await saveConnectedConnection(
      scope,
      consumed.provider,
      identity.data.sub,
      grantedScopes,
      {
        accessToken: token.data.access_token,
        refreshToken: token.data.refresh_token,
        expiresAt: new Date(
          now.getTime() + token.data.expires_in * 1000,
        ).toISOString(),
        scopes: grantedScopes,
      },
      now,
    );
    return { provider: consumed.provider, connectionId };
  } catch (error) {
    await markNeedsReconnect(
      scope,
      consumed.provider,
      error instanceof OAuthSecurityError ? error.code : "oauth_failed",
    );
    if (error instanceof OAuthSecurityError) throw error;
    throw new OAuthSecurityError("invalid_credential");
  }
}

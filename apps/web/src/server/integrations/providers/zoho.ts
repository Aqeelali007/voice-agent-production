import { eq } from "drizzle-orm";
import { z } from "zod";

import { integrations } from "@/db/schema";
import {
  beginOAuthAuthorization,
  consumeOAuthAuthorization,
  integrationOAuthConfig,
  loadOAuthCredential,
  OAuthSecurityError,
  replaceOAuthCredential,
  validateOAuthScopes,
} from "@/server/integrations/oauth";
import { zohoRegionSettings } from "./zoho-regions";
import { type OrgScope, withOrg } from "@/server/tenancy";
import { canManage } from "@/server/workspace";

export const ZOHO_CRM_OAUTH_SCOPES = [
  "ZohoCRM.modules.leads.CREATE",
  "ZohoCRM.modules.leads.UPDATE",
  "ZohoCRM.org.READ",
] as const;

const TokenResponse = z.object({
  access_token: z.string().trim().min(1).max(16384),
  refresh_token: z.string().trim().min(1).max(16384).optional(),
  token_type: z.literal("Bearer"),
  expires_in: z.number().finite().int().positive().max(31_536_000),
  api_domain: z.url(),
  scope: z.string().optional(),
});

const AccountResponse = z.object({
  org: z.array(z.object({ id: z.string().trim().min(1).max(200) })).length(1),
});

export type ZohoOAuthFetch = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

interface ZohoOAuthOptions {
  fetch?: ZohoOAuthFetch;
  now?: Date;
}

/** The workspace's own Zoho client plus endpoints from its allowlisted data centre. Client input never picks a domain. */
export async function getZohoOAuthConfig(scope: OrgScope) {
  const client = await integrationOAuthConfig(scope, "zoho_crm");
  const endpoints = zohoRegionSettings(client?.region);
  return client && endpoints ? { ...client, ...endpoints } : undefined;
}

export async function startZohoOAuth(scope: OrgScope) {
  if (!canManage(scope)) throw new OAuthSecurityError("invalid_connection");
  const config = await getZohoOAuthConfig(scope);
  if (!config) throw new OAuthSecurityError("configuration");
  const authorization = await beginOAuthAuthorization(
    scope,
    "zoho_crm",
    ZOHO_CRM_OAUTH_SCOPES,
  );
  const url = new URL("/oauth/v2/auth", config.accountsOrigin);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: config.clientId,
    scope: authorization.requestedScopes.join(","),
    redirect_uri: authorization.redirectUri,
    access_type: "offline",
    prompt: "consent",
    state: authorization.state,
  }).toString();
  return url.href;
}

function onlyQueryValue(url: URL, name: string) {
  const values = url.searchParams.getAll(name);
  if (values.length > 1) throw new OAuthSecurityError("invalid_callback");
  return values[0];
}

async function responseJson(response: Response) {
  const text = await response.text();
  if (text.length > 65_536) throw new OAuthSecurityError("invalid_credential");
  try {
    return JSON.parse(text);
  } catch {
    throw new OAuthSecurityError("invalid_credential");
  }
}

async function exchangeCode(
  config: NonNullable<Awaited<ReturnType<typeof getZohoOAuthConfig>>>,
  authorization: { verifier: string; redirectUri: string },
  code: string,
  fetchBoundary: ZohoOAuthFetch,
) {
  let response;
  try {
    response = await fetchBoundary(`${config.accountsOrigin}/oauth/v2/token`, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: config.clientId,
        client_secret: config.clientSecret,
        redirect_uri: authorization.redirectUri,
        code,
        // Zoho's current authorization-code flow does not document PKCE.
        // Shared state/PKCE storage remains the verifier boundary if Zoho adds it.
      }),
    });
  } catch {
    throw new OAuthSecurityError("invalid_credential");
  }
  if (!response.ok)
    throw new OAuthSecurityError(
      response.status === 401 || response.status === 403
        ? "insufficient_scope"
        : "invalid_credential",
      undefined,
      `token_exchange_failed status=${response.status}`,
    );
  const token = TokenResponse.safeParse(await responseJson(response));
  if (!token.success) throw new OAuthSecurityError("invalid_credential");
  if (token.data.api_domain !== config.apiOrigin)
    throw new OAuthSecurityError("invalid_callback");
  if (
    token.data.scope &&
    !validateOAuthScopes(token.data.scope.split(","), ZOHO_CRM_OAUTH_SCOPES).ok
  )
    throw new OAuthSecurityError("insufficient_scope");
  return token.data;
}

async function validateAccount(
  config: NonNullable<Awaited<ReturnType<typeof getZohoOAuthConfig>>>,
  accessToken: string,
  fetchBoundary: ZohoOAuthFetch,
) {
  let response;
  try {
    response = await fetchBoundary(`${config.apiOrigin}/crm/v8/org`, {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
      headers: {
        authorization: `Zoho-oauthtoken ${accessToken}`,
        accept: "application/json",
      },
    });
  } catch {
    throw new OAuthSecurityError("invalid_credential");
  }
  if (response.status === 401 || response.status === 403)
    throw new OAuthSecurityError("insufficient_scope");
  if (!response.ok) throw new OAuthSecurityError("invalid_credential");
  const account = AccountResponse.safeParse(await responseJson(response));
  if (!account.success) throw new OAuthSecurityError("invalid_credential");
  return account.data.org[0]!.id;
}

async function prepareZohoConnection(
  scope: OrgScope,
  config: NonNullable<Awaited<ReturnType<typeof getZohoOAuthConfig>>>,
  providerAccountId: string,
) {
  return withOrg(scope.organizationId, async (tx) => {
    const [existing] = await tx
      .select()
      .from(integrations)
      .where(eq(integrations.provider, "zoho_crm"));
    if (
      existing?.providerAccountId &&
      existing.providerAccountId !== providerAccountId
    )
      throw new OAuthSecurityError("invalid_connection");
    if (existing) return existing.id;
    const [created] = await tx
      .insert(integrations)
      .values({
        organizationId: scope.organizationId,
        createdBy: scope.userId,
        name: "Zoho CRM",
        provider: "zoho_crm",
        connectionStatus: "needs_reconnect",
        providerAccountId,
        method: "POST",
        url: `${config.apiOrigin}/crm/v8`,
        auth: "none",
        connectionSettings: {
          region: config.region,
          accountsDomain: config.accountsDomain,
          apiDomain: config.apiDomain,
        },
      })
      .returning({ id: integrations.id });
    if (!created) throw new OAuthSecurityError("invalid_connection");
    return created.id;
  });
}

async function finalizeZohoConnection(
  scope: OrgScope,
  integrationId: string,
  providerAccountId: string,
  config: NonNullable<Awaited<ReturnType<typeof getZohoOAuthConfig>>>,
) {
  await withOrg(scope.organizationId, (tx) =>
    tx
      .update(integrations)
      .set({
        providerAccountId,
        connectionStatus: "connected",
        grantedScopes: [...ZOHO_CRM_OAUTH_SCOPES],
        connectionSettings: {
          region: config.region,
          accountsDomain: config.accountsDomain,
          apiDomain: config.apiDomain,
        },
        lastConnectionCheckAt: new Date(),
        connectionErrorCode: null,
        updatedAt: new Date(),
      })
      .where(eq(integrations.id, integrationId)),
  );
}

async function requireZohoReconnect(scope: OrgScope, code: string) {
  await withOrg(scope.organizationId, (tx) =>
    tx
      .update(integrations)
      .set({
        connectionStatus: "needs_reconnect",
        connectionErrorCode: code,
        lastConnectionCheckAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(integrations.provider, "zoho_crm")),
  );
}

export async function completeZohoOAuth(
  scope: OrgScope,
  callback: string,
  options: ZohoOAuthOptions = {},
) {
  if (!canManage(scope)) throw new OAuthSecurityError("invalid_connection");
  const config = await getZohoOAuthConfig(scope);
  if (!config) throw new OAuthSecurityError("configuration");
  let url;
  try {
    url = new URL(callback);
  } catch {
    throw new OAuthSecurityError("invalid_callback");
  }
  const location = onlyQueryValue(url, "location");
  const accountsServer = onlyQueryValue(url, "accounts-server");
  if (
    (location && location.toLowerCase() !== config.region) ||
    (accountsServer &&
      accountsServer.replace(/\/+$/, "") !== config.accountsOrigin)
  )
    throw new OAuthSecurityError("invalid_callback");

  const state = onlyQueryValue(url, "state");
  if (!state) throw new OAuthSecurityError("invalid_state");
  const authorization = await consumeOAuthAuthorization(
    scope,
    "zoho_crm",
    state,
    callback,
  );
  try {
    const providerError = onlyQueryValue(url, "error");
    if (providerError) throw new OAuthSecurityError("insufficient_scope");
    const code = onlyQueryValue(url, "code");
    if (!code) throw new OAuthSecurityError("invalid_callback");

    const fetchBoundary = options.fetch ?? fetch;
    const token = await exchangeCode(
      config,
      authorization,
      code,
      fetchBoundary,
    );
    const providerAccountId = await validateAccount(
      config,
      token.access_token,
      fetchBoundary,
    );
    const integrationId = await prepareZohoConnection(
      scope,
      config,
      providerAccountId,
    );
    const refreshToken =
      token.refresh_token ??
      (await loadOAuthCredential(scope, integrationId))?.refreshToken;
    if (!refreshToken) throw new OAuthSecurityError("invalid_credential");
    await replaceOAuthCredential(scope, integrationId, "zoho_crm", {
      accessToken: token.access_token,
      refreshToken,
      expiresAt: new Date(
        (options.now ?? new Date()).getTime() + token.expires_in * 1000,
      ).toISOString(),
      scopes: [...ZOHO_CRM_OAUTH_SCOPES],
    });
    await finalizeZohoConnection(
      scope,
      integrationId,
      providerAccountId,
      config,
    );
    return { integrationId, providerAccountId };
  } catch (error) {
    if (error instanceof OAuthSecurityError)
      await requireZohoReconnect(scope, error.code);
    throw error;
  }
}

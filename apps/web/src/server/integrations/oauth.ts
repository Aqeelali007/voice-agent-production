import { createHash, randomBytes } from "node:crypto";

import { and, eq, gt, isNotNull, isNull, lt, or } from "drizzle-orm";

import {
  integrationCredentials,
  integrationOAuthStates,
  integrations,
} from "@/db/schema";
import { googleIntegrationClient } from "@/env";
import {
  loadOAuthClient,
  oauthRedirectUri,
} from "@/server/integrations/oauth-clients";
import {
  credentialsConfigured,
  openOAuthTokenBundle,
  openSecret,
  sealOAuthTokenBundle,
  sealSecret,
  type OAuthTokenBundle,
  type OAuthTokenBundleInput,
} from "@/server/integrations/secrets";
import { type OrgScope, type Tx, withOrg } from "@/server/tenancy";

const DEFAULT_STATE_TTL_MS = 10 * 60 * 1000;
const MAX_STATE_TTL_MS = 10 * 60 * 1000;

type OAuthProvider = "google_calendar" | "google_sheets" | "zoho_crm";
type OAuthErrorCode =
  | "configuration"
  | "invalid_callback"
  | "invalid_connection"
  | "invalid_credential"
  | "invalid_state"
  | "insufficient_scope";

const USER_MESSAGES: Record<OAuthErrorCode, string> = {
  configuration:
    "This integration isn't configured yet. Contact your workspace administrator.",
  invalid_callback:
    "This connection callback isn't valid. Please start the connection again.",
  invalid_connection:
    "This integration connection is not available for the selected provider.",
  invalid_credential:
    "The saved provider connection can't be read. Reconnect the integration.",
  invalid_state:
    "This connection request is invalid or expired. Please start again.",
  insufficient_scope:
    "The provider connection did not grant all required permissions. Please reconnect and approve every requested permission.",
};

/** A deliberate user-safe OAuth failure. Provider payloads and tokens must never become its message. */
export class OAuthSecurityError extends Error {
  constructor(
    readonly code: OAuthErrorCode,
    readonly userMessage = USER_MESSAGES[code],
    /** Operator-only diagnostic (HTTP status, provider error name). Never a code, token, secret, state or URL. */
    readonly hint?: string,
  ) {
    super(userMessage);
    this.name = "OAuthSecurityError";
  }
}

export function oauthUserError(error: unknown) {
  return error instanceof OAuthSecurityError
    ? error.userMessage
    : "We couldn't complete the provider connection. Please try again.";
}

function oauthProvider(provider: string): OAuthProvider | undefined {
  return provider === "google_calendar" ||
    provider === "google_sheets" ||
    provider === "zoho_crm"
    ? provider
    : undefined;
}

/** Google: the platform's client from env (no workspace lookup). Zoho: the workspace's own app (decrypted, server-only). */
export async function integrationOAuthConfig(
  scope: OrgScope,
  provider: string,
) {
  const known = oauthProvider(provider);
  if (!known) return undefined;
  if (known === "zoho_crm") return loadOAuthClient(scope, known);
  const client = googleIntegrationClient();
  return (
    client && {
      clientId: client.clientId,
      clientSecret: client.clientSecret,
      region: undefined,
      redirectUri: oauthRedirectUri(known),
    }
  );
}

function callbackUrl(url: string) {
  const parsed = new URL(url);
  if (
    !["https:", "http:"].includes(parsed.protocol) ||
    parsed.username ||
    parsed.password ||
    parsed.hash
  )
    throw new OAuthSecurityError("invalid_callback");
  return parsed;
}

/**
 * The callback as the provider sent it, on our configured public origin. Behind a proxy or tunnel (ngrok) the server
 * sees its own host (localhost:3000), so the request's origin is replaced; its path and query are kept, so
 * assertOAuthCallbackUrl still rejects any other path and the state row still decides what is consumed.
 */
export function publicOAuthCallback(
  provider: OAuthProvider,
  requestUrl: string,
) {
  const { pathname, search } = new URL(requestUrl);
  const callback = new URL(oauthRedirectUri(provider));
  callback.pathname = pathname;
  callback.search = search;
  return callback.toString();
}

/** Logs one operator line for a failed callback: the error code and a safe hint only (never codes, tokens, state, URLs). */
export function logOAuthCallbackFailure(provider: string, error: unknown) {
  const detail =
    error instanceof OAuthSecurityError
      ? [error.code, error.hint].filter(Boolean).join(" ")
      : `unexpected ${error instanceof Error ? error.name : typeof error}`;
  console.warn(`${provider} OAuth callback failed: ${detail}`);
}

/** Compares origin and path exactly; callback query parameters (code/state) are intentionally ignored. */
export function assertOAuthCallbackUrl(
  callback: string,
  expectedRedirectUri: string,
) {
  let actual;
  let expected;
  try {
    actual = callbackUrl(callback);
    expected = callbackUrl(expectedRedirectUri);
  } catch {
    throw new OAuthSecurityError("invalid_callback");
  }
  if (
    expected.search ||
    expected.hash ||
    actual.origin !== expected.origin ||
    actual.pathname !== expected.pathname
  )
    throw new OAuthSecurityError("invalid_callback");
  return expectedRedirectUri;
}

const normalizeScopes = (value: readonly string[] | string) => {
  const raw = typeof value === "string" ? value.split(/\s+/) : value;
  return [...new Set(raw.map((scope) => scope.trim()).filter(Boolean))];
};

export function validateOAuthScopes(
  granted: readonly string[] | string,
  required: readonly string[] | string,
): { ok: true } | { ok: false; missing: string[]; error: OAuthSecurityError } {
  const available = new Set(normalizeScopes(granted));
  const missing = normalizeScopes(required).filter(
    (scope) => !available.has(scope),
  );
  return missing.length === 0
    ? { ok: true }
    : {
        ok: false,
        missing,
        error: new OAuthSecurityError("insufficient_scope"),
      };
}

/** Generates an RFC 7636 S256 verifier/challenge pair. Keep the verifier server-side. */
export function createPkcePair() {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge, method: "S256" as const };
}

const stateHash = (state: string) =>
  createHash("sha256").update(state).digest("hex");

export async function beginOAuthAuthorization(
  scope: OrgScope,
  providerValue: string,
  requiredScopes: readonly string[],
  options: { now?: number; ttlMs?: number } = {},
) {
  const provider = oauthProvider(providerValue);
  const config = await integrationOAuthConfig(scope, providerValue);
  if (!provider || !config) throw new OAuthSecurityError("configuration");
  const requestedScopes = normalizeScopes([...requiredScopes]);
  if (!requestedScopes.length)
    throw new OAuthSecurityError("insufficient_scope");
  if (!credentialsConfigured()) throw new OAuthSecurityError("configuration");

  const now = options.now ?? Date.now();
  const ttlMs = Math.min(
    Math.max(options.ttlMs ?? DEFAULT_STATE_TTL_MS, 1),
    MAX_STATE_TTL_MS,
  );
  const id = crypto.randomUUID();
  const state = randomBytes(32).toString("base64url");
  const pkce = createPkcePair();
  await withOrg(scope.organizationId, async (tx) => {
    await tx
      .delete(integrationOAuthStates)
      .where(
        or(
          lt(integrationOAuthStates.expiresAt, new Date(now)),
          isNotNull(integrationOAuthStates.consumedAt),
        ),
      );
    await tx.insert(integrationOAuthStates).values({
      id,
      organizationId: scope.organizationId,
      userId: scope.userId,
      provider,
      stateHash: stateHash(state),
      redirectUri: config.redirectUri,
      requestedScopes,
      pkceVerifierSecret: sealSecret(pkce.verifier, id),
      expiresAt: new Date(now + ttlMs),
      createdAt: new Date(now),
    });
  });

  return {
    state,
    codeChallenge: pkce.challenge,
    codeChallengeMethod: pkce.method,
    redirectUri: config.redirectUri,
    requestedScopes,
    expiresAt: new Date(now + ttlMs).toISOString(),
  };
}

export async function consumeOAuthAuthorization(
  scope: OrgScope,
  providerValue: string,
  state: string,
  callback: string,
  now = Date.now(),
) {
  const provider = oauthProvider(providerValue);
  if (!provider) throw new OAuthSecurityError("configuration");
  // The client is loaded afterwards by workspace; the state row, not request params, decides what is consumed.
  const redirectUri = oauthRedirectUri(provider);
  assertOAuthCallbackUrl(callback, redirectUri);
  const callbackState = new URL(callback).searchParams.getAll("state");
  if (callbackState.length !== 1 || callbackState[0] !== state)
    throw new OAuthSecurityError("invalid_state");

  const [consumed] = await withOrg(scope.organizationId, (tx) =>
    tx
      .delete(integrationOAuthStates)
      .where(
        and(
          eq(integrationOAuthStates.stateHash, stateHash(state)),
          eq(integrationOAuthStates.userId, scope.userId),
          eq(integrationOAuthStates.provider, provider),
          eq(integrationOAuthStates.redirectUri, redirectUri),
          gt(integrationOAuthStates.expiresAt, new Date(now)),
          isNull(integrationOAuthStates.consumedAt),
        ),
      )
      .returning(),
  );
  if (!consumed) throw new OAuthSecurityError("invalid_state");
  const verifier = openSecret(consumed.pkceVerifierSecret, consumed.id);
  if (!verifier) throw new OAuthSecurityError("invalid_credential");
  return {
    verifier,
    redirectUri: consumed.redirectUri,
    requestedScopes: consumed.requestedScopes,
  };
}

function requireOauthConnection(
  row: { provider: string } | undefined,
  provider: OAuthProvider,
) {
  if (!row || row.provider !== provider)
    throw new OAuthSecurityError("invalid_connection");
}

export async function replaceOAuthCredentialInTransaction(
  tx: Tx,
  scope: OrgScope,
  integrationId: string,
  providerValue: string,
  bundle: OAuthTokenBundleInput,
  now = new Date(),
) {
  const provider = oauthProvider(providerValue);
  if (!provider) throw new OAuthSecurityError("invalid_connection");
  if (!credentialsConfigured()) throw new OAuthSecurityError("configuration");
  let sealed;
  try {
    sealed = sealOAuthTokenBundle(bundle, integrationId);
  } catch {
    throw new OAuthSecurityError("invalid_credential");
  }
  const expiresAt = bundle.expiresAt ? new Date(bundle.expiresAt) : null;

  const [connection] = await tx
    .select({ provider: integrations.provider })
    .from(integrations)
    .where(eq(integrations.id, integrationId));
  requireOauthConnection(connection, provider);
  await tx
    .insert(integrationCredentials)
    .values({
      organizationId: scope.organizationId,
      integrationId,
      secret: sealed,
      credentialKind: "oauth_tokens",
      credentialState: "ready",
      expiresAt,
    })
    .onConflictDoUpdate({
      target: integrationCredentials.integrationId,
      set: {
        secret: sealed,
        credentialKind: "oauth_tokens",
        credentialState: "ready",
        expiresAt,
        updatedAt: now,
      },
    });
}

export async function replaceOAuthCredential(
  scope: OrgScope,
  integrationId: string,
  providerValue: string,
  bundle: OAuthTokenBundleInput,
) {
  return withOrg(scope.organizationId, (tx) =>
    replaceOAuthCredentialInTransaction(
      tx,
      scope,
      integrationId,
      providerValue,
      bundle,
    ),
  );
}

export async function loadOAuthCredential(
  scope: OrgScope,
  integrationId: string,
): Promise<OAuthTokenBundle | undefined> {
  const [found] = await withOrg(scope.organizationId, (tx) =>
    tx
      .select({
        credential: integrationCredentials,
        provider: integrations.provider,
      })
      .from(integrationCredentials)
      .innerJoin(
        integrations,
        eq(integrations.id, integrationCredentials.integrationId),
      )
      .where(eq(integrationCredentials.integrationId, integrationId)),
  );
  const credential = found?.credential;
  if (
    !credential ||
    !oauthProvider(found.provider) ||
    credential.credentialKind !== "oauth_tokens" ||
    !["ready", "expired"].includes(credential.credentialState)
  )
    return undefined;
  return openOAuthTokenBundle(credential.secret, integrationId);
}

export interface OAuthTokenRefresh {
  accessToken: string;
  refreshToken?: string;
  expiresIn?: number;
  scopes?: readonly string[];
}

function rotateCredential(
  tx: Tx,
  integrationId: string,
  current: OAuthTokenBundle,
  refresh: OAuthTokenRefresh,
  now: Date,
) {
  const expiresIn =
    refresh.expiresIn === undefined ? undefined : refresh.expiresIn;
  if (
    expiresIn !== undefined &&
    (!Number.isFinite(expiresIn) || expiresIn < 0 || expiresIn > 31_536_000)
  )
    throw new OAuthSecurityError("invalid_credential");
  const replacement: OAuthTokenBundle = {
    version: 1,
    accessToken: refresh.accessToken,
    refreshToken: refresh.refreshToken ?? current.refreshToken,
    expiresAt:
      expiresIn === undefined
        ? null
        : new Date(now.getTime() + expiresIn * 1000).toISOString(),
    scopes: refresh.scopes ? normalizeScopes(refresh.scopes) : current.scopes,
  };
  let secret;
  try {
    secret = sealOAuthTokenBundle(replacement, integrationId);
  } catch {
    throw new OAuthSecurityError("invalid_credential");
  }
  return tx
    .update(integrationCredentials)
    .set({
      secret,
      credentialKind: "oauth_tokens",
      credentialState: "ready",
      expiresAt: replacement.expiresAt ? new Date(replacement.expiresAt) : null,
      updatedAt: now,
    })
    .where(eq(integrationCredentials.integrationId, integrationId))
    .then(() => replacement);
}

export async function rotateOAuthCredential(
  scope: OrgScope,
  integrationId: string,
  providerValue: string,
  refresh: OAuthTokenRefresh,
  now = new Date(),
) {
  const provider = oauthProvider(providerValue);
  if (!provider) throw new OAuthSecurityError("invalid_connection");
  return withOrg(scope.organizationId, async (tx) => {
    const [connection] = await tx
      .select({ provider: integrations.provider })
      .from(integrations)
      .where(eq(integrations.id, integrationId));
    requireOauthConnection(connection, provider);
    const [credential] = await tx
      .select()
      .from(integrationCredentials)
      .where(eq(integrationCredentials.integrationId, integrationId))
      .for("update");
    if (
      !credential ||
      credential.credentialKind !== "oauth_tokens" ||
      !["ready", "expired"].includes(credential.credentialState)
    )
      throw new OAuthSecurityError("invalid_credential");
    const current = openOAuthTokenBundle(credential.secret, integrationId);
    if (!current) throw new OAuthSecurityError("invalid_credential");
    return rotateCredential(tx, integrationId, current, refresh, now);
  });
}

export async function refreshOAuthCredential(
  scope: OrgScope,
  integrationId: string,
  providerValue: string,
  refresh: (current: OAuthTokenBundle) => Promise<OAuthTokenRefresh>,
  options: {
    failedAccessToken?: string;
    minimumValidityMs: number;
    now?: Date;
  },
) {
  const provider = oauthProvider(providerValue);
  if (!provider) throw new OAuthSecurityError("invalid_connection");
  const now = options.now ?? new Date();
  return withOrg(scope.organizationId, async (tx) => {
    const [connection] = await tx
      .select({ provider: integrations.provider })
      .from(integrations)
      .where(eq(integrations.id, integrationId))
      .for("update");
    requireOauthConnection(connection, provider);
    const [credential] = await tx
      .select()
      .from(integrationCredentials)
      .where(eq(integrationCredentials.integrationId, integrationId))
      .for("update");
    if (
      !credential ||
      credential.credentialKind !== "oauth_tokens" ||
      !["ready", "expired"].includes(credential.credentialState)
    )
      throw new OAuthSecurityError("invalid_credential");
    const current = openOAuthTokenBundle(credential.secret, integrationId);
    if (!current) throw new OAuthSecurityError("invalid_credential");

    if (options.failedAccessToken) {
      if (current.accessToken !== options.failedAccessToken)
        return { credential: current, changed: true };
    } else {
      const expiresAt = current.expiresAt
        ? Date.parse(current.expiresAt)
        : Number.NEGATIVE_INFINITY;
      if (expiresAt > now.getTime() + options.minimumValidityMs)
        return { credential: current, changed: false };
    }

    const replacement = await refresh(current);
    return {
      credential: await rotateCredential(
        tx,
        integrationId,
        current,
        replacement,
        now,
      ),
      changed: true,
    };
  });
}

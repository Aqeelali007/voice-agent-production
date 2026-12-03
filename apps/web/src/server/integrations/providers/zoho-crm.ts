import { eq } from "drizzle-orm";
import { z } from "zod";

import { integrations } from "@/db/schema";
import { getIntegrationAction } from "@/server/integrations/catalog";
import {
  OAuthSecurityError,
  refreshOAuthCredential,
  validateOAuthScopes,
} from "@/server/integrations/oauth";
import { type OrgScope, withOrg } from "@/server/tenancy";

import { getZohoOAuthConfig } from "./zoho";

const MAX_RESPONSE_BYTES = 65_536;
const REQUEST_TIMEOUT_MS = 10_000;
const TOKEN_VALIDITY_BUFFER_MS = 0;

const ProviderResult = z.object({
  data: z
    .array(
      z.object({
        code: z.string().max(200).optional(),
        status: z.string().max(200).optional(),
        details: z
          .object({
            id: z.string().trim().min(1).max(200),
          })
          .optional(),
      }),
    )
    .length(1),
});

const RefreshResult = z.object({
  access_token: z.string().trim().min(1).max(16_384),
  refresh_token: z.string().trim().min(1).max(16_384).optional(),
  expires_in: z.number().int().min(1).max(31_536_000),
  token_type: z
    .string()
    .trim()
    .refine((value) => value.toLowerCase() === "bearer"),
  api_domain: z.url(),
  scope: z.string().trim().max(64_000).optional(),
});

type LeadFields = {
  firstName?: string;
  lastName?: string;
  email?: string;
  phone?: string;
  company?: string;
  source?: string;
  notes?: string;
};

export type ZohoCrmFetch = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

export type ZohoCrmErrorCode =
  | "invalid_input"
  | "configuration"
  | "connection_unavailable"
  | "authentication"
  | "insufficient_scope"
  | "provider_validation"
  | "authorization"
  | "rate_limited"
  | "invalid_response"
  | "outcome_unknown";

const ERROR_MESSAGES: Record<ZohoCrmErrorCode, string> = {
  invalid_input: "The Zoho CRM action input is invalid.",
  configuration:
    "The Zoho CRM connection is configured for a different region.",
  connection_unavailable:
    "The Zoho CRM connection is unavailable. Reconnect it before trying again.",
  authentication:
    "The Zoho CRM connection is not authenticated. Reconnect the integration.",
  insufficient_scope:
    "The Zoho CRM connection did not grant the required lead permission.",
  provider_validation:
    "Zoho CRM could not accept the lead information provided.",
  authorization: "Zoho CRM denied permission to perform this lead action.",
  rate_limited:
    "Zoho CRM temporarily limited requests. The lead action was not repeated.",
  invalid_response:
    "Zoho CRM returned an invalid response, so the lead action could not be verified.",
  outcome_unknown:
    "The Zoho CRM result could not be confirmed. The action was not repeated.",
};

/** A concise provider-boundary failure; it never carries provider bodies or tokens. */
export class ZohoCrmError extends Error {
  constructor(
    readonly code: ZohoCrmErrorCode,
    readonly retryable = false,
    readonly outcome: "failed" | "unknown" = code === "outcome_unknown"
      ? "unknown"
      : "failed",
  ) {
    super(ERROR_MESSAGES[code]);
    this.name = "ZohoCrmError";
  }
}

interface ZohoCrmOptions {
  fetch?: ZohoCrmFetch;
  now?: Date;
  timeoutMs?: number;
}

function parseInput<T>(
  actionId: "create_lead" | "update_lead",
  input: unknown,
) {
  const parsed = getIntegrationAction(
    "zoho_crm",
    actionId,
  ).inputSchema.schema.safeParse(input);
  if (!parsed.success) throw new ZohoCrmError("invalid_input");
  return parsed.data as T;
}

function mapLead(lead: LeadFields) {
  const mapped: Record<string, string> = {};
  if (lead.firstName !== undefined) mapped.First_Name = lead.firstName;
  if (lead.lastName !== undefined) mapped.Last_Name = lead.lastName;
  if (lead.email !== undefined) mapped.Email = lead.email;
  if (lead.phone !== undefined) mapped.Phone = lead.phone;
  if (lead.company !== undefined) mapped.Company = lead.company;
  if (lead.source !== undefined) mapped.Lead_Source = lead.source;
  if (lead.notes !== undefined) mapped.Description = lead.notes;
  return mapped;
}

async function requireContext(
  scope: OrgScope,
  integrationId: string,
  actionId: "create_lead" | "update_lead",
) {
  const config = await getZohoOAuthConfig(scope);
  if (!config) throw new ZohoCrmError("configuration");

  const [connection] = await withOrg(scope.organizationId, (tx) =>
    tx.select().from(integrations).where(eq(integrations.id, integrationId)),
  );
  if (
    !connection ||
    connection.provider !== "zoho_crm" ||
    connection.connectionStatus !== "connected"
  )
    throw new ZohoCrmError("connection_unavailable");

  if (
    connection.connectionSettings.region !== config.region ||
    connection.connectionSettings.accountsDomain !== config.accountsDomain ||
    connection.connectionSettings.apiDomain !== config.apiDomain
  )
    throw new ZohoCrmError("configuration");

  const requiredScopes = getIntegrationAction(
    "zoho_crm",
    actionId,
  ).requiredScopes;
  const granted = validateOAuthScopes(connection.grantedScopes, requiredScopes);
  if (!granted.ok) throw new ZohoCrmError("insufficient_scope");
  return { config, requiredScopes };
}

function timeoutError() {
  return new DOMException("The operation timed out.", "TimeoutError");
}

async function abortable<T>(promise: Promise<T>, signal: AbortSignal) {
  if (signal.aborted) throw signal.reason ?? timeoutError();
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason ?? timeoutError());
    signal.addEventListener("abort", abort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", abort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
  });
}

function boundedFailure(outcome: "failed" | "unknown") {
  return outcome === "unknown"
    ? new ZohoCrmError("invalid_response", false, "unknown")
    : new ZohoCrmError("authentication");
}

async function readJson(
  response: Response,
  signal: AbortSignal,
  outcome: "failed" | "unknown",
) {
  const declared = response.headers.get("content-length");
  if (
    declared &&
    (!/^\d+$/.test(declared) ||
      !Number.isSafeInteger(Number(declared)) ||
      Number(declared) > MAX_RESPONSE_BYTES)
  )
    throw boundedFailure(outcome);
  const reader = response.body?.getReader();
  if (!reader) throw boundedFailure(outcome);
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const read = await abortable(reader.read(), signal);
      if (read.done) break;
      length += read.value.byteLength;
      if (length > MAX_RESPONSE_BYTES) {
        void reader.cancel().catch(() => undefined);
        throw boundedFailure(outcome);
      }
      chunks.push(read.value);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    ) as unknown;
  } catch (error) {
    if (error instanceof ZohoCrmError) throw error;
    if (signal.aborted) {
      void reader.cancel().catch(() => undefined);
      throw outcome === "unknown"
        ? new ZohoCrmError("outcome_unknown", false, "unknown")
        : new ZohoCrmError("authentication");
    }
    throw boundedFailure(outcome);
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // The aborted stream may still be settling; no provider detail is exposed.
    }
  }
}

function requestTimeout(timeoutMs: number) {
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000)
    throw new ZohoCrmError("configuration");
  return AbortSignal.timeout(timeoutMs);
}

async function providerJson(
  fetchBoundary: ZohoCrmFetch,
  url: string,
  init: RequestInit,
  options: ZohoCrmOptions,
  phase: "refresh" | "write",
) {
  const outcome = phase === "write" ? "unknown" : "failed";
  const signal = requestTimeout(options.timeoutMs ?? REQUEST_TIMEOUT_MS);
  let response: Response;
  try {
    response = await abortable(
      fetchBoundary(url, {
        ...init,
        cache: "no-store",
        redirect: "error",
        signal,
      }),
      signal,
    );
    if (phase === "write" && !response.ok) throw httpError(response.status);
    if (phase === "refresh" && !response.ok)
      throw new ZohoCrmError("authentication");
    return {
      status: response.status,
      value: await readJson(response, signal, outcome),
    };
  } catch (error) {
    if (error instanceof ZohoCrmError) throw error;
    throw outcome === "unknown"
      ? new ZohoCrmError("outcome_unknown", false, "unknown")
      : new ZohoCrmError("authentication");
  }
}

function httpError(status: number) {
  if (status === 401) return new ZohoCrmError("authentication");
  if (status === 403) return new ZohoCrmError("authorization");
  if (status === 429) return new ZohoCrmError("rate_limited");
  if (status === 408) return new ZohoCrmError("outcome_unknown");
  if (status >= 500) return new ZohoCrmError("outcome_unknown");
  if (status >= 400 && status < 500)
    return new ZohoCrmError("provider_validation");
  return new ZohoCrmError("invalid_response");
}

async function writeLead(
  scope: OrgScope,
  integrationId: string,
  actionId: "create_lead" | "update_lead",
  lead: LeadFields,
  leadId: string | undefined,
  options: ZohoCrmOptions,
) {
  const { config, requiredScopes } = await requireContext(
    scope,
    integrationId,
    actionId,
  );
  const url =
    actionId === "create_lead"
      ? `${config.apiOrigin}/crm/v8/Leads`
      : `${config.apiOrigin}/crm/v8/Leads/${encodeURIComponent(leadId!)}`;
  const record = {
    ...mapLead(lead),
    ...(leadId === undefined ? {} : { id: leadId }),
  };

  try {
    let token = await accessToken(
      scope,
      integrationId,
      requiredScopes,
      config,
      options,
    );
    let write;
    try {
      write = await writeOnce(
        options,
        url,
        token.credential.accessToken,
        record,
        actionId,
      );
    } catch (error) {
      if (
        !(error instanceof ZohoCrmError) ||
        error.code !== "authentication" ||
        token.changed
      )
        throw error;
      token = await accessToken(
        scope,
        integrationId,
        requiredScopes,
        config,
        options,
        token.credential.accessToken,
      );
      write = await writeOnce(
        options,
        url,
        token.credential.accessToken,
        record,
        actionId,
      );
    }
    const parsed = ProviderResult.safeParse(write.value);
    if (write.status === 207) {
      const item = parsed.success ? parsed.data.data[0] : undefined;
      if (item?.status?.toLowerCase() !== "success" || !item.details?.id)
        throw new ZohoCrmError("provider_validation");
    }
    if (!parsed.success)
      throw new ZohoCrmError("invalid_response", false, "unknown");
    const item = parsed.data.data[0]!;
    const returnedId = item.details?.id;
    if (
      item.code?.toUpperCase() !== "SUCCESS" ||
      item.status?.toLowerCase() !== "success" ||
      !returnedId ||
      (leadId !== undefined && returnedId !== leadId)
    )
      throw new ZohoCrmError("invalid_response", false, "unknown");

    return { kind: "crm_lead" as const, leadId: returnedId };
  } catch (error) {
    if (error instanceof ZohoCrmError) throw error;
    throw new ZohoCrmError("outcome_unknown", false, "unknown");
  }
}

async function accessToken(
  scope: OrgScope,
  integrationId: string,
  requiredScopes: readonly string[],
  config: NonNullable<Awaited<ReturnType<typeof getZohoOAuthConfig>>>,
  options: ZohoCrmOptions,
  failedAccessToken?: string,
) {
  try {
    const result = await refreshOAuthCredential(
      scope,
      integrationId,
      "zoho_crm",
      async (current) => {
        if (!current.refreshToken) throw new ZohoCrmError("authentication");
        const value = await providerJson(
          options.fetch ?? fetch,
          `${config.accountsOrigin}/oauth/v2/token`,
          {
            method: "POST",
            headers: {
              "content-type": "application/x-www-form-urlencoded",
              accept: "application/json",
            },
            body: new URLSearchParams({
              grant_type: "refresh_token",
              client_id: config.clientId,
              client_secret: config.clientSecret,
              refresh_token: current.refreshToken,
            }),
          },
          options,
          "refresh",
        );
        const parsed = RefreshResult.safeParse(value.value);
        if (!parsed.success || parsed.data.api_domain !== config.apiOrigin)
          throw new ZohoCrmError("authentication");
        const scopes = parsed.data.scope
          ? parsed.data.scope.split(/[,\s]+/).filter(Boolean)
          : current.scopes;
        if (!validateOAuthScopes(scopes, requiredScopes).ok)
          throw new ZohoCrmError("insufficient_scope");
        return {
          accessToken: parsed.data.access_token,
          refreshToken: parsed.data.refresh_token,
          expiresIn: parsed.data.expires_in,
          scopes,
        };
      },
      {
        failedAccessToken,
        minimumValidityMs: TOKEN_VALIDITY_BUFFER_MS,
        now: options.now,
      },
    );
    if (!validateOAuthScopes(result.credential.scopes, requiredScopes).ok)
      throw new ZohoCrmError("insufficient_scope");
    return result;
  } catch (error) {
    if (error instanceof ZohoCrmError) throw error;
    if (error instanceof OAuthSecurityError)
      throw new ZohoCrmError("authentication");
    throw new ZohoCrmError("authentication");
  }
}

async function writeOnce(
  options: ZohoCrmOptions,
  url: string,
  accessToken: string,
  record: Record<string, string>,
  actionId: "create_lead" | "update_lead",
) {
  return providerJson(
    options.fetch ?? fetch,
    url,
    {
      method: actionId === "create_lead" ? "POST" : "PUT",
      headers: {
        accept: "application/json",
        authorization: `Zoho-oauthtoken ${accessToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ data: [record] }),
    },
    options,
    "write",
  );
}

export async function createZohoCrmLead(
  scope: OrgScope,
  integrationId: string,
  input: unknown,
  options: ZohoCrmOptions = {},
) {
  const parsed = parseInput<{ lead: LeadFields }>("create_lead", input);
  return writeLead(
    scope,
    integrationId,
    "create_lead",
    parsed.lead,
    undefined,
    options,
  );
}

export async function updateZohoCrmLead(
  scope: OrgScope,
  integrationId: string,
  input: unknown,
  options: ZohoCrmOptions = {},
) {
  const parsed = parseInput<{ leadId: string; lead: LeadFields }>(
    "update_lead",
    input,
  );
  return writeLead(
    scope,
    integrationId,
    "update_lead",
    parsed.lead,
    parsed.leadId,
    options,
  );
}

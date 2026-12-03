import type { Tool } from "@voice/agent-config";
import { and, asc, eq, getTableColumns, sql } from "drizzle-orm";
import { z } from "zod";

import {
  INTEGRATION_AUTH,
  INTEGRATION_METHODS,
  integrationCredentials,
  integrations,
} from "@/db/schema";
import { audit } from "@/server/agents/agents";
import type { Confirmation } from "@/server/integrations/confirmation";
import { executeCoordinatedTool } from "@/server/integrations/execute";
import { callEndpoint, type EndpointResult } from "@/server/integrations/http";
import {
  CREDENTIALS_HELP,
  credentialsConfigured,
  openSecret,
  sealSecret,
} from "@/server/integrations/secrets";
import { type OrgScope, withOrg } from "@/server/tenancy";
import type { Session } from "@/server/runtime/session";

// A workspace's integrations: API endpoints its agents' tools call, always inside its own organization
// (withOrg + row-level security). Secrets are decrypted only to make a call, and never returned.

export const IntegrationInput = z
  .strictObject({
    name: z.string().trim().min(1, "Give it a name.").max(80),
    method: z.enum(INTEGRATION_METHODS),
    url: z
      .url({ protocol: /^https?$/, error: "Use an http or https address." })
      .max(2000),
    auth: z.enum(INTEGRATION_AUTH),
    authHeader: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9-]{1,64}$/, "Use a header name like X-API-Key.")
      .optional(),
    secret: z.string().max(4000).optional(), // empty: keep the saved one
  })
  .refine((i) => i.auth !== "header" || i.authHeader, {
    path: ["authHeader"],
    message: "Name the header the key goes in.",
  });

const columns = {
  ...getTableColumns(integrations),
  hasSecret: sql<boolean>`exists (select 1 from integration_credentials c where c.integration_id = integrations.id)`,
};

/** The workspace's integrations, without secrets: whether one is saved is all a page needs. */
export function listIntegrations(scope: OrgScope) {
  return withOrg(scope.organizationId, (tx) =>
    tx.select(columns).from(integrations).orderBy(asc(integrations.name)),
  );
}

export async function getIntegration(scope: OrgScope, id: string) {
  const [row] = await withOrg(scope.organizationId, (tx) =>
    tx.select(columns).from(integrations).where(eq(integrations.id, id)),
  );
  return row;
}

/** Creates (no id) or updates an integration; a new secret replaces the saved one. */
export async function saveIntegration(
  scope: OrgScope,
  id: string | undefined,
  input: unknown,
): Promise<{ id: string } | { error: string }> {
  const parsed = IntegrationInput.safeParse(input);
  if (!parsed.success)
    return { error: parsed.error.issues[0]?.message ?? "Check the fields." };
  const { secret, ...fields } = parsed.data;
  const existing = id ? await getIntegration(scope, id) : undefined;
  if (id && !existing) return { error: "This integration doesn't exist." };
  if (id && existing?.provider !== "custom_api")
    return { error: "This connection is managed by its provider setup." };
  const newSecret =
    fields.auth === "none" ? undefined : secret?.trim() || undefined;
  if (newSecret && !credentialsConfigured()) return { error: CREDENTIALS_HELP };
  if (fields.auth !== "none" && !newSecret && !(id && existing?.hasSecret))
    return { error: "Paste the token or key it signs in with." };

  return withOrg(scope.organizationId, async (tx) => {
    const values = {
      ...fields,
      authHeader: fields.auth === "header" ? fields.authHeader : null,
    };
    const [row] = id
      ? await tx
          .update(integrations)
          .set({ ...values, updatedAt: new Date() })
          .where(eq(integrations.id, id))
          .returning({ id: integrations.id })
      : await tx
          .insert(integrations)
          .values({
            ...values,
            organizationId: scope.organizationId,
            createdBy: scope.userId,
          })
          .returning({ id: integrations.id });
    if (!row) return { error: "This integration doesn't exist." };

    if (fields.auth === "none")
      await tx
        .delete(integrationCredentials)
        .where(eq(integrationCredentials.integrationId, row.id));
    else if (newSecret) {
      const sealed = {
        secret: sealSecret(newSecret, row.id),
        credentialKind: "custom_api_secret" as const,
        credentialState: "ready" as const,
        expiresAt: null,
        updatedAt: new Date(),
      };
      await tx
        .insert(integrationCredentials)
        .values({
          integrationId: row.id,
          organizationId: scope.organizationId,
          ...sealed,
        })
        .onConflictDoUpdate({
          target: integrationCredentials.integrationId,
          set: sealed,
        });
    }
    await audit(
      tx,
      scope,
      id ? "integration.updated" : "integration.created",
      row.id,
      { name: fields.name, secretChanged: Boolean(newSecret) }, // never the secret itself
      "integration",
    );
    return { id: row.id };
  });
}

export async function deleteIntegration(scope: OrgScope, id: string) {
  return withOrg(scope.organizationId, async (tx) => {
    const [row] = await tx
      .delete(integrations)
      .where(
        and(eq(integrations.id, id), eq(integrations.provider, "custom_api")),
      )
      .returning({ name: integrations.name });
    if (row)
      await audit(
        tx,
        scope,
        "integration.deleted",
        id,
        { name: row.name },
        "integration",
      );
    return Boolean(row);
  });
}

/** Calls the integration's endpoint with the input, signing in with its decrypted secret. */
export async function runIntegration(
  scope: OrgScope,
  id: string,
  input: Record<string, unknown>,
): Promise<EndpointResult> {
  const found = await withOrg(scope.organizationId, async (tx) => {
    const [row] = await tx
      .select()
      .from(integrations)
      .where(eq(integrations.id, id));
    const [credential] = await tx
      .select()
      .from(integrationCredentials)
      .where(eq(integrationCredentials.integrationId, id));
    return (
      row && {
        row,
        sealed:
          credential?.credentialKind === "custom_api_secret" &&
          credential.credentialState === "ready"
            ? credential.secret
            : undefined,
      }
    );
  });
  if (!found)
    return { ok: false, ms: 0, error: "This integration doesn't exist." };
  if (found.row.provider !== "custom_api")
    return {
      ok: false,
      ms: 0,
      error: "This connection is managed by its provider integration.",
    };

  const { row, sealed } = found;
  const headers: Record<string, string> = {};
  if (row.auth !== "none") {
    const secret = sealed && openSecret(sealed, id);
    if (!secret)
      return {
        ok: false,
        ms: 0,
        error:
          "The saved token can't be read (CREDENTIALS_KEY may have changed). Save it again.",
      };
    headers[row.auth === "bearer" ? "authorization" : row.authHeader!] =
      row.auth === "bearer" ? `Bearer ${secret}` : secret;
  }
  return callEndpoint({ method: row.method, url: row.url, headers, input });
}

/** A test run from the integration's page: the result is kept to show next to it. */
export async function testIntegration(
  scope: OrgScope,
  id: string,
  input: Record<string, unknown>,
) {
  const result = await runIntegration(scope, id, input);
  await withOrg(scope.organizationId, (tx) =>
    tx
      .update(integrations)
      .set({
        lastTestAt: new Date(),
        lastTestOk: result.ok,
        lastTestSummary: result.ok
          ? `Answered ${result.status} in ${result.ms} ms`
          : result.error,
      })
      .where(eq(integrations.id, id)),
  );
  return result;
}

/** Runs an agent's tool: the input must fit the tool's schema, and the tool must be connected. */
export async function executeTool(
  scope: OrgScope,
  tool: Tool,
  input: Record<string, unknown>,
  session?: Session,
  attemptKey?: string,
  confirmation?: Confirmation,
): Promise<EndpointResult> {
  if (!tool.integration_id)
    return {
      ok: false,
      ms: 0,
      error: `"${tool.name}" isn't connected to an integration.`,
    };
  const problem = inputProblem(tool.input_schema, input);
  if (session)
    return executeCoordinatedTool(
      scope,
      session,
      tool,
      input,
      runIntegration,
      problem,
      attemptKey,
      confirmation,
    );
  if (problem) return { ok: false, ms: 0, error: problem };
  return runIntegration(scope, tool.integration_id, input);
}

const JSON_TYPES: Record<
  string,
  [check: (value: unknown) => boolean, words: string]
> = {
  string: [(v) => typeof v === "string", "text"],
  number: [(v) => typeof v === "number", "a number"],
  integer: [(v) => Number.isInteger(v), "a whole number"],
  boolean: [(v) => typeof v === "boolean", "true or false"],
  array: [Array.isArray, "a list"],
  object: [
    (v) => typeof v === "object" && v !== null && !Array.isArray(v),
    "an object",
  ],
};

/** Why the input doesn't fit the tool's schema (required fields and their types), if it doesn't. */
export function inputProblem(
  schema: Tool["input_schema"],
  input: Record<string, unknown>,
) {
  const properties = (schema.properties ?? {}) as Record<
    string,
    { type?: string }
  >;
  for (const name of (schema.required ?? []) as string[])
    if (input[name] === undefined || input[name] === null || input[name] === "")
      return `"${name}" is needed.`;
  for (const [name, value] of Object.entries(input)) {
    const known = JSON_TYPES[properties[name]?.type ?? ""];
    if (known && !known[0](value)) return `"${name}" should be ${known[1]}.`;
  }
  return undefined;
}

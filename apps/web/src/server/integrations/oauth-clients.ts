import { eq } from "drizzle-orm";
import { z } from "zod";

import { appBaseUrl, googleIntegrationClient } from "@/env";
import { integrationOAuthClients } from "@/db/schema";
import {
  credentialsConfigured,
  openSecret,
  sealSecret,
} from "@/server/integrations/secrets";
import { isZohoRegion } from "@/server/integrations/providers/zoho-regions";
import { type OrgScope, withOrg } from "@/server/tenancy";
import { canManage } from "@/server/workspace";

export type OAuthClientProvider =
  "google_calendar" | "google_sheets" | "zoho_crm";

/** Zoho: the URL a business registers in its own console. Google: the platform's registered URI (both services share it). */
export const oauthRedirectUri = (provider: OAuthClientProvider) =>
  (provider !== "zoho_crm" && googleIntegrationClient()?.redirectUri) ||
  `${appBaseUrl()}/api/integrations/${provider === "zoho_crm" ? "zoho" : "google"}/callback`;

const ClientInput = z.object({
  clientId: z.string().trim().min(1, "Enter the client ID.").max(500),
  clientSecret: z.string().trim().min(1, "Enter the client secret.").max(2000),
  region: z.string().trim().toLowerCase().optional(),
});

/** Zoho only (Google uses the platform client). Manager-only. Validates and stores the workspace's OAuth app; the secret is encrypted and never read back out. */
export async function saveOAuthClient(
  scope: OrgScope,
  provider: "zoho_crm",
  input: unknown,
): Promise<{ error?: string; saved?: true }> {
  if (!canManage(scope))
    return { error: "Only the workspace's owners and admins can change this." };
  const parsed = ClientInput.safeParse(input);
  if (!parsed.success)
    return { error: parsed.error.issues[0]?.message ?? "Check the details." };
  const { clientId, clientSecret, region } = parsed.data;
  if (!isZohoRegion(region)) return { error: "Choose your Zoho data centre." };
  if (!credentialsConfigured())
    return { error: "Saving credentials isn't available right now." };
  await withOrg(scope.organizationId, async (tx) => {
    const [existing] = await tx
      .select({ id: integrationOAuthClients.id })
      .from(integrationOAuthClients)
      .where(eq(integrationOAuthClients.provider, provider));
    const id = existing?.id ?? crypto.randomUUID();
    const values = {
      clientId,
      clientSecret: sealSecret(clientSecret, id),
      region: region!,
      updatedAt: new Date(),
    };
    if (existing)
      await tx
        .update(integrationOAuthClients)
        .set(values)
        .where(eq(integrationOAuthClients.id, id));
    else
      await tx.insert(integrationOAuthClients).values({
        id,
        organizationId: scope.organizationId,
        provider,
        ...values,
      });
  });
  return { saved: true };
}

/** What the page may show: whether a client is saved, never the secret (or the id). */
export async function oauthClientStatus(scope: OrgScope, provider: "zoho_crm") {
  const [row] = await withOrg(scope.organizationId, (tx) =>
    tx
      .select({ region: integrationOAuthClients.region })
      .from(integrationOAuthClients)
      .where(eq(integrationOAuthClients.provider, provider)),
  );
  return { saved: Boolean(row), region: row?.region ?? undefined };
}

/** Server-only: the workspace's decrypted client, or undefined if none is saved or it can't be read. */
export async function loadOAuthClient(scope: OrgScope, provider: "zoho_crm") {
  const [row] = await withOrg(scope.organizationId, (tx) =>
    tx
      .select()
      .from(integrationOAuthClients)
      .where(eq(integrationOAuthClients.provider, provider)),
  );
  const clientSecret = row && openSecret(row.clientSecret, row.id);
  if (!row || !clientSecret) return undefined;
  return {
    clientId: row.clientId,
    clientSecret,
    region: row.region ?? undefined,
    redirectUri: oauthRedirectUri(provider),
  };
}

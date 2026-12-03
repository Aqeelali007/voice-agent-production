"use server";

import { refresh } from "next/cache";
import { z } from "zod";

import { attachIntegration, attachProvider } from "@/server/agents/tools";
import { saveOAuthClient } from "@/server/integrations/oauth-clients";
import {
  connectWhatsApp,
  disconnectIntegration,
  saveConnectionSettings,
} from "@/server/integrations/setup";
import { requireOrg } from "@/server/tenancy";

const Id = z.uuid();

export async function saveConnectionSettingsAction(
  integrationId: string,
  input: unknown,
  agentId?: string,
): Promise<{ error?: string; saved?: true; attached?: true }> {
  const id = Id.safeParse(integrationId);
  if (!id.success) return { error: "This connection doesn't exist." };
  const scope = await requireOrg();
  const result = await saveConnectionSettings(scope, id.data, input);
  if (!result.saved) return result;
  const agent = Id.safeParse(agentId);
  const added = agent.success
    ? await attachIntegration(scope, agent.data, id.data)
    : undefined;
  refresh();
  return added && !("error" in added) ? { ...result, attached: true } : result;
}

export async function disconnectIntegrationAction(
  integrationId: string,
): Promise<{ error?: string; done?: true }> {
  const id = Id.safeParse(integrationId);
  if (!id.success) return { error: "This connection doesn't exist." };
  const result = await disconnectIntegration(await requireOrg(), id.data);
  if (result.done) refresh();
  return result;
}

const OAuthProvider = z.literal("zoho_crm"); // Google uses the platform's client

export async function saveOAuthClientAction(
  provider: string,
  input: unknown,
): Promise<{ error?: string; saved?: true }> {
  const parsed = OAuthProvider.safeParse(provider);
  if (!parsed.success) return { error: "This integration doesn't exist." };
  const result = await saveOAuthClient(await requireOrg(), parsed.data, input);
  if (result.saved) refresh();
  return result;
}

export async function connectWhatsAppAction(
  input: unknown,
  agentId?: string,
): Promise<{ error?: string; saved?: true; attached?: true }> {
  const scope = await requireOrg();
  const result = await connectWhatsApp(scope, input);
  if (!result.saved) return result;
  const agent = Id.safeParse(agentId);
  const added = agent.success
    ? await attachProvider(scope, agent.data, "whatsapp")
    : undefined;
  refresh();
  return added && !("error" in added) ? { ...result, attached: true } : result;
}

import { NextResponse } from "next/server";

import { appBaseUrl } from "@/env";
import {
  agentDestination,
  clearAgent,
  takeAgent,
} from "@/server/integrations/agent-return";
import {
  logOAuthCallbackFailure,
  OAuthSecurityError,
  publicOAuthCallback,
} from "@/server/integrations/oauth";
import { completeZohoOAuth } from "@/server/integrations/providers/zoho";
import { requireOrg } from "@/server/tenancy";
import { canManage } from "@/server/workspace";

async function handle(request: Request) {
  // Back to the app's public address: behind a proxy or tunnel the request's own origin is localhost.
  const destination = (success: boolean, reason?: string) => {
    const url = new URL(`${appBaseUrl()}/integrations`);
    url.searchParams.set("oauth", success ? "connected" : "reconnect_required");
    url.searchParams.set("provider", "zoho_crm");
    if (reason) url.searchParams.set("reason", reason);
    return NextResponse.redirect(url);
  };
  const scope = await requireOrg();
  if (!canManage(scope)) return destination(false);

  try {
    await completeZohoOAuth(
      scope,
      publicOAuthCallback("zoho_crm", request.url),
    );
    const agentId = takeAgent(request);
    if (!agentId) return destination(true);
    return NextResponse.redirect(
      `${appBaseUrl()}${await agentDestination(scope, agentId, "zoho_crm")}`,
    );
  } catch (error) {
    logOAuthCallbackFailure("Zoho", error);
    return destination(
      false,
      error instanceof OAuthSecurityError ? error.code : "invalid_callback",
    );
  }
}

export async function GET(request: Request) {
  return clearAgent(await handle(request));
}

import { type NextRequest, NextResponse } from "next/server";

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
import { completeGoogleIntegrationOAuth } from "@/server/integrations/providers/google";
import { requireOrg } from "@/server/tenancy";
import { canManage } from "@/server/workspace";

// Back to the app's public address: behind a proxy or tunnel the request's own origin is localhost.
function result(status: string) {
  const response = NextResponse.redirect(
    `${appBaseUrl()}/integrations?oauth=${status}`,
  );
  response.headers.set("cache-control", "no-store");
  return response;
}

/** Completes only a state-bound customer integration connection. */
async function handle(request: NextRequest) {
  const scope = await requireOrg();
  if (!canManage(scope)) return result("google_reconnect");
  // The user declined on Google's consent screen; nothing was issued, so nothing is stored.
  if (request.nextUrl.searchParams.get("error") === "access_denied")
    return result("google_denied");
  try {
    // Calendar and Sheets share one callback URI.
    const connected = await completeGoogleIntegrationOAuth(
      scope,
      publicOAuthCallback("google_calendar", request.url),
    );
    const agentId = takeAgent(request);
    if (!agentId) return result("google_connected");
    // Connected from an agent's Actions page: register the service's actions on that agent's draft.
    const back = NextResponse.redirect(
      `${appBaseUrl()}${await agentDestination(scope, agentId, connected.provider)}`,
    );
    back.headers.set("cache-control", "no-store");
    return back;
  } catch (error) {
    logOAuthCallbackFailure("Google", error);
    return result(
      error instanceof OAuthSecurityError && error.code === "insufficient_scope"
        ? "google_scope"
        : "google_reconnect",
    );
  }
}

export async function GET(request: NextRequest) {
  return clearAgent(await handle(request));
}

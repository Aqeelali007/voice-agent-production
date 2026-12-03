import { type NextRequest, NextResponse } from "next/server";

import { appBaseUrl } from "@/env";
import { rememberAgent } from "@/server/integrations/agent-return";
import { OAuthSecurityError } from "@/server/integrations/oauth";
import { startGoogleIntegrationOAuth } from "@/server/integrations/providers/google";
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

/** Starts a customer Calendar/Sheets connection, never Better Auth sign-in. */
export async function GET(request: NextRequest) {
  const scope = await requireOrg();
  if (!canManage(scope)) return result("google_reconnect");
  try {
    const authorization = await startGoogleIntegrationOAuth(
      scope,
      request.nextUrl.searchParams.get("provider") ?? "",
    );
    const response = NextResponse.redirect(authorization);
    response.headers.set("cache-control", "no-store");
    return rememberAgent(
      response,
      request.nextUrl.searchParams.get("agent"),
      authorization,
    );
  } catch (error) {
    return result(
      error instanceof OAuthSecurityError && error.code === "configuration"
        ? "google_unavailable"
        : "google_reconnect",
    );
  }
}

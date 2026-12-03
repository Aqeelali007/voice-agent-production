import { NextResponse } from "next/server";

import {
  getZohoOAuthConfig,
  startZohoOAuth,
} from "@/server/integrations/providers/zoho";
import { rememberAgent } from "@/server/integrations/agent-return";
import { oauthUserError } from "@/server/integrations/oauth";
import { requireOrg } from "@/server/tenancy";
import { canManage } from "@/server/workspace";

export async function GET(request?: Request) {
  const scope = await requireOrg();
  if (!canManage(scope))
    return NextResponse.json(
      { error: "Only the workspace's owners and admins can connect this." },
      { status: 403 },
    );
  try {
    const authorization = await startZohoOAuth(scope);
    return rememberAgent(
      NextResponse.redirect(authorization),
      request ? new URL(request.url).searchParams.get("agent") : null,
      authorization,
    );
  } catch (error) {
    return NextResponse.json(
      { error: oauthUserError(error) },
      { status: (await getZohoOAuthConfig(scope)) ? 400 : 503 },
    );
  }
}

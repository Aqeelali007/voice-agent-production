import type { NextResponse } from "next/server";
import { z } from "zod";

import { attachProvider } from "@/server/agents/tools";
import type { OrgScope } from "@/server/tenancy";

// Connecting from an agent's Actions page: the OAuth round trip leaves the app, so the agent being set up rides
// in a short-lived httpOnly cookie bound to that attempt's OAuth state ("<agent>.<state>"). A callback attaches
// only when its own validated state matches, and every callback outcome clears the cookie. Attaching still
// checks the agent belongs to the signed-in workspace and the connection is ready.
const COOKIE = "integration_agent";
const PATH = "/api/integrations";

export function rememberAgent(
  response: NextResponse,
  agentId: string | null,
  authorizationUrl: string,
) {
  const id = z.uuid().safeParse(agentId);
  const state = new URL(authorizationUrl).searchParams.get("state");
  if (id.success && state)
    response.cookies.set(COOKIE, `${id.data}.${state}`, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: PATH,
      maxAge: 15 * 60,
    });
  return response;
}

/** The remembered agent, only when the cookie was made for this callback's OAuth state. */
export function takeAgent(request: Request) {
  const raw = request.headers
    .get("cookie")
    ?.match(new RegExp(`(?:^|; )${COOKIE}=([^;]+)`))?.[1];
  const state = new URL(request.url).searchParams.get("state");
  const [agent, remembered] = (raw ?? "").split(".");
  const id = z.uuid().safeParse(agent);
  return id.success && state && remembered === state ? id.data : undefined;
}

/** Clears the cookie; callbacks do this on every outcome. */
export function clearAgent(response: NextResponse) {
  response.cookies.delete({ name: COOKIE, path: PATH });
  return response;
}

/** Where to go after the provider connected: the agent's Actions page if it was added, else finish setup. */
export async function agentDestination(
  scope: OrgScope,
  agentId: string,
  provider: string,
) {
  const added = await attachProvider(scope, agentId, provider);
  return "error" in added
    ? `/integrations/connect/${provider}?agent=${agentId}`
    : `/agents/${agentId}/tools`;
}

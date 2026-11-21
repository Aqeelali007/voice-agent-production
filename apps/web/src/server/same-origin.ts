import type { NextRequest } from "next/server";

import { env } from "@/env";

/**
 * True when a browser request was sent by another site. The session cookie is SameSite=Lax, so other
 * sites can't post with it anyway; API routes refuse them early with this too.
 */
export function fromOtherSite(request: NextRequest) {
  const origin = request.headers.get("origin");
  const ours = new URL(env("BETTER_AUTH_URL") ?? request.nextUrl.origin).origin;
  return origin !== null && origin !== ours;
}

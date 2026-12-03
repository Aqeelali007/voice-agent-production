import { type NextRequest, NextResponse } from "next/server";

import { fail, runtimeSession, UNAUTHORIZED } from "@/server/runtime/http";
import { sessionSpec } from "@/server/runtime/runtime";

/** The voice runtime fetches the spec and business facts for the call it's starting. */
export async function GET(request: NextRequest) {
  const session = await runtimeSession(request);
  if (!session) return UNAUTHORIZED();
  const found = await sessionSpec(session);
  if (!found) return fail(404, "This agent version doesn't exist anymore.");
  return NextResponse.json(found);
}

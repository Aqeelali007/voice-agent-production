import type { NextRequest } from "next/server";

import { runtimeSession, UNAUTHORIZED } from "@/server/runtime/http";
import { hangUpCall } from "@/server/telephony/transfer";

/** The voice runtime ended the session's phone call: hang it up on Vobiz too (contract C4, idempotent). */
export async function POST(request: NextRequest) {
  const session = await runtimeSession(request);
  if (!session) return UNAUTHORIZED();
  return hangUpCall(session);
}

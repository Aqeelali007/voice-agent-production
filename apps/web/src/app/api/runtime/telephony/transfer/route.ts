import type { NextRequest } from "next/server";

import { runtimeSession, UNAUTHORIZED } from "@/server/runtime/http";
import { startTransfer, transferState } from "@/server/telephony/transfer";

/**
 * The voice runtime hands the session's phone call to a person (contract C3). The number is the agent spec's
 * hand-off destination; the request's body ({destination, reason}) never chooses it.
 */
export async function POST(request: NextRequest) {
  const session = await runtimeSession(request);
  if (!session) return UNAUTHORIZED();
  return startTransfer(session);
}

/** The transfer's state: {state: "dialing" | "answered" | "failed", reason?}. */
export async function GET(request: NextRequest) {
  const session = await runtimeSession(request);
  if (!session) return UNAUTHORIZED();
  return transferState(session);
}

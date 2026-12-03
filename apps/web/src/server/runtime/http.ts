import { eq } from "drizzle-orm";
import { type NextRequest, NextResponse } from "next/server";

import { calls } from "@/db/schema";
import { readSessionToken, type Session } from "@/server/runtime/session";
import { withOrg } from "@/server/tenancy";

/** The session in the request's bearer token, or undefined if it's missing, forged or expired. */
export const sessionOf = (request: NextRequest) =>
  readSessionToken(
    request.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1],
  );

/**
 * The session every /api/runtime/* route acts in. A phone call's token travels in Vobiz's stream address, so it
 * counts only while its call is: the call's row must exist in the token's workspace for the token's agent and be
 * in progress (one indexed read). `reporting`: the end report also lands after Vobiz said the call hung up;
 * endCall itself takes each session's report once.
 */
export async function runtimeSession(
  request: NextRequest,
  { reporting = false } = {},
): Promise<Session | undefined> {
  const session = sessionOf(request);
  if (!session || session.channel !== "phone") return session;
  if (session.call !== session.sid) return undefined;
  const [call] = await withOrg(session.org, (tx) =>
    tx
      .select({ agentId: calls.agentId, status: calls.status })
      .from(calls)
      .where(eq(calls.id, session.sid)),
  );
  return call?.agentId === session.agent &&
    (reporting || call.status === "in_progress")
    ? session
    : undefined;
}

export const fail = (status: number, message: string) =>
  NextResponse.json({ error: { message } }, { status });

export const UNAUTHORIZED = () =>
  fail(401, "This call's session token is missing, invalid or expired.");

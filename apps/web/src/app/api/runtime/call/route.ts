import { after, type NextRequest, NextResponse } from "next/server";

import {
  CallEnd,
  CallStart,
  endCall,
  startCall,
  summarize,
} from "@/server/calls/calls";
import { analyseCallOnce } from "@/server/improvements/analysis";
import { refreshRecommendations } from "@/server/improvements/recommendations";
import { fail, sessionOf, UNAUTHORIZED } from "@/server/runtime/http";

/** The voice runtime reports that the session's call started. */
export async function POST(request: NextRequest) {
  const session = sessionOf(request);
  if (!session) return UNAUTHORIZED();
  const body = CallStart.safeParse(await request.json().catch(() => undefined));
  if (!body.success) return fail(400, "Say whether it's a voice or text call.");
  const startedAt = await startCall(session, body.data);
  // When the call started, the first connection's on a reconnect: the runtime times the call from it.
  return NextResponse.json({
    ok: true,
    started_at: startedAt?.toISOString() ?? null,
  });
}

/** The voice runtime reports that the session's call ended, with what happened in it. */
export async function PATCH(request: NextRequest) {
  const session = sessionOf(request);
  if (!session) return UNAUTHORIZED();
  const body = CallEnd.safeParse(await request.json().catch(() => undefined));
  if (!body.success) return fail(400, "That isn't a call record.");
  if (await endCall(session, body.data)) {
    // The runtime doesn't wait for either: they run after the answer.
    after(() => summarize(session));
    after(async () => {
      const analysis = await analyseCallOnce(
        session.org,
        session.sid,
        "call_end",
      ); // phone calls only
      if (!analysis.error)
        await refreshRecommendations(session.org, session.sid);
    });
  }
  return NextResponse.json({ ok: true });
}

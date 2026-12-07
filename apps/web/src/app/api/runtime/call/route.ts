import { after, type NextRequest, NextResponse } from "next/server";

import {
  CallEnd,
  CallProgress,
  CallStart,
  endCall,
  saveProgress,
  startCall,
  summarize,
} from "@/server/calls/calls";
import { analyseCallOnce } from "@/server/improvements/analysis";
import { refreshRecommendations } from "@/server/improvements/recommendations";
import { fail, runtimeSession, UNAUTHORIZED } from "@/server/runtime/http";

/** The voice runtime reports that the session's call started. */
export async function POST(request: NextRequest) {
  const session = await runtimeSession(request);
  if (!session) return UNAUTHORIZED();
  const body = CallStart.safeParse(await request.json().catch(() => undefined));
  if (!body.success) return fail(400, "Say whether it's a voice or text call.");
  const startedAt = await startCall(session, body.data);
  if (startedAt === null)
    return fail(
      400,
      "The call's channel isn't the one its session was made for.",
    );
  if (!startedAt && session.channel === "phone") return UNAUTHORIZED(); // it finished after runtimeSession's check
  // Where the runtime's time limit starts: a phone call's first connection (never its ringing), else the call's start.
  return NextResponse.json({
    ok: true,
    started_at: startedAt?.toISOString() ?? null,
  });
}

/** The voice runtime reports that the session's call ended, with what happened in it. */
export async function PATCH(request: NextRequest) {
  const session = await runtimeSession(request, { reporting: true });
  if (!session) return UNAUTHORIZED();
  const body = CallEnd.safeParse(await request.json().catch(() => undefined));
  if (
    !body.success ||
    (body.data.connected_seconds !== undefined && session.channel !== "phone")
  )
    return fail(400, "That isn't a call record.");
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

/** The call so far, while it runs: replaces the last save; refused once the call isn't in progress. */
export async function PUT(request: NextRequest) {
  const session = await runtimeSession(request);
  if (!session) return UNAUTHORIZED();
  const body = CallProgress.safeParse(
    await request.json().catch(() => undefined),
  );
  if (!body.success) return fail(400, "That isn't a call record.");
  if (!(await saveProgress(session, body.data)))
    return fail(409, "The call isn't in progress.");
  return NextResponse.json({ ok: true });
}

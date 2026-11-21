import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { fail, sessionOf, UNAUTHORIZED } from "@/server/runtime/http";
import { runTool } from "@/server/runtime/runtime";

const ExecuteRequest = z.strictObject({
  input: z.record(z.string(), z.unknown()),
});

/** Runs one of the agent's tools for the call; the integration's credentials never leave the dashboard. */
export async function POST(
  request: NextRequest,
  { params }: RouteContext<"/api/runtime/tools/[id]/execute">,
) {
  const session = sessionOf(request);
  if (!session) return UNAUTHORIZED();
  const parsed = ExecuteRequest.safeParse(
    await request.json().catch(() => null),
  );
  if (!parsed.success) return fail(400, "Send the tool's input as an object.");
  return NextResponse.json(
    await runTool(session, (await params).id, parsed.data.input),
  );
}

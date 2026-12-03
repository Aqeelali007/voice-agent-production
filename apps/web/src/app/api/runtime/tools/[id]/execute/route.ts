import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { fail, runtimeSession, UNAUTHORIZED } from "@/server/runtime/http";
import { runTool } from "@/server/runtime/runtime";

const ExecuteRequest = z.strictObject({
  input: z.record(z.string(), z.unknown()),
  attempt_key: z.uuid().transform((value) => value.toLowerCase()),
  // Set by the voice runtime's own code once the caller agreed, never by the model; proposal_id comes from
  // an earlier needs_confirmation answer (server/integrations/confirmation.ts).
  caller_confirmed: z.boolean().optional(),
  proposal_id: z.string().max(200).optional(),
});

/** Runs one of the agent's tools for the call; the integration's credentials never leave the dashboard. */
export async function POST(
  request: NextRequest,
  { params }: RouteContext<"/api/runtime/tools/[id]/execute">,
) {
  const session = await runtimeSession(request);
  if (!session) return UNAUTHORIZED();
  const parsed = ExecuteRequest.safeParse(
    await request.json().catch(() => null),
  );
  if (!parsed.success) return fail(400, "Send the tool's input as an object.");
  return NextResponse.json(
    await runTool(
      session,
      (await params).id,
      parsed.data.input,
      parsed.data.attempt_key,
      parsed.data.caller_confirmed ? parsed.data.proposal_id : undefined,
    ),
  );
}

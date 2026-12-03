import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { fail, runtimeSession, UNAUTHORIZED } from "@/server/runtime/http";
import { searchKnowledge } from "@/server/runtime/runtime";

const SearchRequest = z.strictObject({
  query: z.string().trim().min(1).max(500),
  limit: z.number().int().min(1).max(8).optional(),
});

/** Passages from the agent's documents for the call's question. */
export async function POST(request: NextRequest) {
  const session = await runtimeSession(request);
  if (!session) return UNAUTHORIZED();
  const parsed = SearchRequest.safeParse(
    await request.json().catch(() => null),
  );
  if (!parsed.success) return fail(400, "Send a query.");
  const result = await searchKnowledge(
    session,
    parsed.data.query,
    parsed.data.limit,
  );
  return "error" in result
    ? fail(503, result.error)
    : NextResponse.json(result);
}

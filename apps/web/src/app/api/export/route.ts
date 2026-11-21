import { NextResponse } from "next/server";

import { overLimit } from "@/server/rate-limit";
import { requireOrg } from "@/server/tenancy";
import { exportWorkspace } from "@/server/workspace";

const fail = (status: number, message: string) =>
  NextResponse.json({ error: { message } }, { status });

/** The signed-in workspace's data as one JSON file (src/server/workspace.ts), for its owners and admins. */
export async function GET() {
  const scope = await requireOrg();
  const limited = await overLimit("workspace.export", scope.userId);
  if (limited) return fail(429, limited);
  const data = await exportWorkspace(scope);
  if (!data)
    return fail(403, "Only the workspace's owners and admins can export it.");
  const day = data.exportedAt.slice(0, 10);
  return new NextResponse(JSON.stringify(data, null, 2), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="workspace-${day}.json"`,
      "cache-control": "no-store",
    },
  });
}

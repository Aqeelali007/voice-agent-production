import { headers } from "next/headers";
import { unstable_rethrow } from "next/navigation";

import { listAgents } from "@/server/agents/agents";
import { auth } from "@/server/auth";
import { callResult, listCalls } from "@/server/calls/calls";
import { requireOrg } from "@/server/tenancy";

export type ShellData = {
  workspace: string;
  name: string;
  email: string;
  agents: { id: string; name: string }[];
  onCalls: number; // calls in progress right now
};

/**
 * What the sidebar, top bar and command palette show, from existing server functions only.
 * The layout passes the promise down unawaited, so pages never wait for it. Null when signed out
 * (proxy.ts and each page's requireOrg() handle that) or when loading fails; the shell then shows less.
 */
export async function loadShell(): Promise<ShellData | null> {
  try {
    const requestHeaders = await headers();
    const session = await auth.api.getSession({ headers: requestHeaders });
    if (!session) return null;
    const scope = await requireOrg();
    const [organizations, agents, inProgress] = await Promise.all([
      auth.api.listOrganizations({ headers: requestHeaders }),
      listAgents(scope),
      listCalls(scope, { outcome: "in_progress" }),
    ]);
    return {
      workspace:
        organizations.find((o) => o.id === scope.organizationId)?.name ??
        "Workspace",
      name: session.user.name,
      email: session.user.email,
      agents: agents.map(({ id, name }) => ({ id, name })),
      // listCalls' "in progress" includes calls that never reported their end; callResult tells them apart.
      onCalls: inProgress.filter((c) => callResult(c) === "In progress").length,
    };
  } catch (error) {
    unstable_rethrow(error); // Next's own signals (prerendering, redirects) are not failures
    console.error("loading the app shell failed", error);
    return null;
  }
}

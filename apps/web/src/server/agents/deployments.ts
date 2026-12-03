import { eq } from "drizzle-orm";

import { agents } from "@/db/schema";
import { audit, getAgent, transition } from "@/server/agents/agents";
import {
  deploymentProblem,
  live,
  phoneAgentProblem,
} from "@/server/agents/approval";
import {
  type AgentStatus,
  blockedReason,
  nextStatus,
} from "@/server/agents/lifecycle";
import { type OrgScope, type Tx, withOrg } from "@/server/tenancy";

// Going online and offline (SPEC-platform.md, "Agent lifecycle"). The approved version in use
// (deployed_version_id) takes calls only while the agent is ONLINE or DEGRADED, and only once the checks for
// it pass: what it needs from the workspace hasn't changed since approval, and the voice runtime can run it.
// Each action checks first, then applies its result in one transaction that re-reads the agent, so nothing is
// left half done.

// shortcut: no endpoint is registered and nothing is drained yet: no call reaches a deployed agent before the
// phone line (9.3), which adds both (the runtime's /deployments, and waiting for live calls to finish).

const CHANGED = { error: "The agent changed meanwhile. Try again." };

/** The agent, unless it's gone, and its version in use. */
async function current(scope: OrgScope, id: string) {
  const found = await getAgent(scope, id);
  if (!found) return undefined;
  const { agent, versions } = found;
  return {
    agent,
    inUse: versions.find((v) => v.id === agent.deployedVersionId),
    versions,
  };
}

/** Applies `apply` if the agent is still as it was checked (status and version in use), else changes nothing. */
function ifUnchanged<T>(
  scope: OrgScope,
  checked: {
    id: string;
    status: AgentStatus;
    deployedVersionId: string | null;
  },
  apply: (tx: Tx) => Promise<T>,
) {
  return withOrg(scope.organizationId, async (tx) => {
    const [now] = await tx
      .select()
      .from(agents)
      .where(eq(agents.id, checked.id))
      .for("update");
    return now?.status === checked.status &&
      now.deployedVersionId === checked.deployedVersionId
      ? apply(tx)
      : undefined;
  });
}

/** Go online: checks the version in use, then ONLINE, or FAILED with the reason. */
export async function activateAgent(
  scope: OrgScope,
  id: string,
): Promise<{ error?: string }> {
  const phone = await phoneAgentProblem(scope, id);
  if (phone) return { error: phone };
  const found = await current(scope, id);
  if (!found) return { error: "This agent doesn't exist." };
  const { agent, inUse } = found;
  const blocked = blockedReason(agent.status, "activate");
  if (blocked || !inUse)
    return { error: blocked ?? "Approve a version first." };
  const problem = await deploymentProblem(scope, id, inUse);
  const applied = await ifUnchanged(scope, agent, async (tx) => {
    await transition(tx, id, agent.status, "activate");
    await transition(
      tx,
      id,
      "DEPLOYMENT_PENDING",
      problem ? "failed" : "health_passed",
      problem,
    );
    await audit(
      tx,
      scope,
      problem ? "agent.activation_failed" : "agent.activated",
      id,
      problem
        ? { version: inUse.number, reason: problem }
        : { version: inUse.number },
    );
    return {};
  });
  return applied ?? CHANGED;
}

/** Take offline: the agent stops taking calls. */
export async function deactivateAgent(
  scope: OrgScope,
  id: string,
): Promise<{ error?: string }> {
  const found = await current(scope, id);
  if (!found) return { error: "This agent doesn't exist." };
  const { agent } = found;
  if (!nextStatus(agent.status, "deactivate"))
    return { error: "The agent isn't online." };
  const applied = await ifUnchanged(scope, agent, async (tx) => {
    await transition(tx, id, agent.status, "deactivate");
    await audit(tx, scope, "agent.deactivated", id, {});
    return {};
  });
  return applied ?? CHANGED;
}

/**
 * Checks a live agent again: DEGRADED with the reason while its version can't take calls, ONLINE again once it
 * can. Returns the status after the check.
 */
export async function checkAgentHealth(
  scope: OrgScope,
  id: string,
): Promise<{ status?: AgentStatus }> {
  const found = await current(scope, id);
  if (!found?.inUse || !live(found.agent.status))
    return { status: found?.agent.status };
  const { agent } = found;
  const problem = await deploymentProblem(scope, id, found.inUse);
  const status = await ifUnchanged(scope, agent, async (tx) => {
    if (problem && agent.status === "ONLINE")
      await transition(tx, id, "ONLINE", "health_degraded", problem);
    else if (problem)
      await tx
        .update(agents)
        .set({ statusReason: problem })
        .where(eq(agents.id, id));
    else if (agent.status === "DEGRADED")
      await transition(tx, id, "DEGRADED", "health_passed");
    return problem ? ("DEGRADED" as const) : ("ONLINE" as const);
  });
  return { status: status ?? agent.status };
}

/**
 * Rollback: puts an earlier approved version in use once its checks pass. A live agent stays live and new calls
 * use it (calls in progress keep theirs); an offline one goes online with it next time.
 */
export async function deployVersion(
  scope: OrgScope,
  id: string,
  versionId: string,
): Promise<{ error?: string }> {
  const phone = await phoneAgentProblem(scope, id);
  if (phone) return { error: phone };
  const found = await current(scope, id);
  if (!found) return { error: "This agent doesn't exist." };
  const { agent, inUse } = found;
  const version = found.versions.find(
    (v) => v.id === versionId && v.state === "approved",
  );
  if (!version) return { error: "Only approved versions can be put in use." };
  if (version.id === inUse?.id)
    return { error: `Version ${version.number} is in use already.` };
  if (!["OFFLINE", "FAILED", "ONLINE", "DEGRADED"].includes(agent.status))
    return { error: "Wait for the current setup to finish." };
  const problem = await deploymentProblem(scope, id, version);
  if (problem) return { error: `Not switched: ${problem}` };
  const applied = await ifUnchanged(scope, agent, async (tx) => {
    await tx
      .update(agents)
      .set({ deployedVersionId: version.id })
      .where(eq(agents.id, id));
    if (agent.status === "DEGRADED")
      await transition(tx, id, "DEGRADED", "health_passed");
    await audit(tx, scope, "agent.version_deployed", id, {
      version: version.number,
      from: inUse?.number,
    });
    return {};
  });
  return applied ?? CHANGED;
}

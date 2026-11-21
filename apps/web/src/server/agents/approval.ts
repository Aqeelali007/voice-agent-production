import type { AgentSpec } from "@voice/agent-config";
import { eq } from "drizzle-orm";
import { cache } from "react";

import { agents, agentVersions } from "@/db/schema";
import { listProblems } from "@/lib/flow/problems";
import { voiceProblem } from "@/lib/voice-settings";
import { audit, getAgent, lockDraft, transition } from "@/server/agents/agents";
import {
  type AgentStatus,
  nextStatus,
  STATUS_INFO,
} from "@/server/agents/lifecycle";
import { listIntegrations } from "@/server/integrations/integrations";
import { listDocuments } from "@/server/knowledge/documents";
import {
  RUNTIME_HELP,
  runtimeConfigured,
  runtimeProblem,
} from "@/server/runtime/session";
import { latestScenarioRun, specHash } from "@/server/scenarios/scenarios";
import { type OrgScope, withOrg } from "@/server/tenancy";
import { ownCartesiaVoices } from "@/server/voice-library/cartesia";

// Approval (SPEC-platform.md, "Agent lifecycle"): check every part of the draft → freeze it (hash, approver,
// time) → set the agent up → health check → OFFLINE. Approval never puts an agent online. A later version is
// approved the same way while the agent isn't taking calls, and then becomes the deployed one.

/** Where a problem gets fixed; the review page links each problem there. */
export type ApprovalPart =
  "design" | "flow" | "voice" | "knowledge" | "tools" | "tests" | "runtime";
export type ApprovalProblem = { part: ApprovalPart; text: string };

type Found = NonNullable<Awaited<ReturnType<typeof getAgent>>>;
type Run = Awaited<ReturnType<typeof latestScenarioRun>>;

/**
 * The agent's draft with what it's checked against (the workspace's integrations and documents, the latest
 * scenario run) and every problem that keeps it from being approved; undefined if nothing is designed yet.
 */
export const reviewDraft = cache(
  async (scope: OrgScope, { agent, versions }: Found) => {
    const version = versions.find((v) => v.id === agent.draftVersionId);
    const spec = version?.spec;
    if (!version || !spec) return undefined;
    const [integrations, documents, run] = await Promise.all([
      listIntegrations(scope),
      listDocuments(scope),
      latestScenarioRun(scope, agent.id, spec),
    ]);
    const problems: ApprovalProblem[] =
      version.state === "approved"
        ? [
            {
              part: "design",
              text: `Version ${version.number} is approved already.`,
            },
          ]
        : [
            ...listProblems(spec).map((p) => ({
              part: "flow" as const,
              text: p.message,
            })),
            ...partProblems(spec, integrations, documents),
          ];
    const tests = version.state === "draft" && testsProblem(spec, run);
    if (tests) problems.push({ part: "tests", text: tests });
    if (problems.length === 0 && !approvable(agent.status))
      problems.push({
        part: "design",
        text: `An agent that's ${STATUS_INFO[agent.status].label.toLowerCase()} can't be approved.`,
      });
    return { version, spec, integrations, documents, run, problems };
  },
); // cache(): see getAgent

/** Taking calls: approving a new version then puts it in use for new calls, without going offline. */
export const live = (status: AgentStatus) =>
  STATUS_INFO[status].group === "online";

const approvable = (status: AgentStatus) =>
  nextStatus(status, "approve") !== undefined || live(status);

/**
 * Why an approved version can't take calls now, or undefined: something it needs changed since it was approved
 * (a document, an integration or its key, the voice), or the voice runtime can't run it (its GET /health).
 */
export async function deploymentProblem(
  scope: OrgScope,
  agentId: string,
  version: { id: string; spec: AgentSpec | null },
) {
  if (!version.spec) return "This version has no design.";
  const [integrations, documents] = await Promise.all([
    listIntegrations(scope),
    listDocuments(scope),
  ]);
  const [problem] = partProblems(version.spec, integrations, documents);
  return problem?.text ?? (await runtimeProblem(scope, agentId, version.id));
}

/** What the version needs from the workspace and the dashboard: its voice, documents, integrations and keys. */
function partProblems(
  spec: AgentSpec,
  integrations: {
    id: string;
    name: string;
    auth: string;
    hasSecret: boolean;
  }[],
  documents: { id: string; fileName: string; status: string }[],
): ApprovalProblem[] {
  const problems: ApprovalProblem[] = [];
  const voice = voiceProblem(
    spec.voice,
    ownCartesiaVoices().map((v) => v.voiceId),
  );
  if (voice) problems.push({ part: "voice", text: voice });
  for (const { document_id } of spec.knowledge_sources) {
    const doc = documents.find((d) => d.id === document_id);
    if (doc?.status !== "ready")
      problems.push({
        part: "knowledge",
        text: !doc
          ? "A document the agent uses was deleted."
          : doc.status === "failed"
            ? `“${doc.fileName}” couldn't be read.`
            : `“${doc.fileName}” isn't ready to search yet.`,
      });
  }
  for (const tool of spec.tools) {
    const to = integrations.find((i) => i.id === tool.integration_id);
    if (!to || (to.auth !== "none" && !to.hasSecret))
      problems.push({
        part: "tools",
        text: to
          ? `“${to.name}” has no saved key or token, so “${tool.name}” can't call it.`
          : `“${tool.name}” isn't connected to an integration.`,
      });
  }
  if (!runtimeConfigured())
    problems.push({ part: "runtime", text: RUNTIME_HELP });
  return problems;
}

/** Approval needs a run of this exact draft in which every scenario ran and none failed critically. */
function testsProblem(spec: AgentSpec, run: Run) {
  const tests = (n: number) => `${n} scenario test${n === 1 ? "" : "s"}`;
  const unrun = run?.results.filter((r) => r.verdict === "error").length;
  if (spec.test_scenarios.length === 0)
    return "The draft has no test scenarios. Generate it again with the builder to get some.";
  if (!run) return "Run the scenario tests.";
  if (!run.current)
    return "The draft changed after the last scenario test run. Run the tests again.";
  if (run.critical)
    return `${tests(run.critical)} failed critically. Fix the agent, then run the tests again.`;
  if (unrun) return `${tests(unrun)} didn't run. Run the tests again.`;
  return undefined;
}

/**
 * Approves the agent's draft: checks every part again and asks the voice runtime whether it can run it, then
 * freezes the version (hash, approver, time) and puts it in use. An agent that isn't taking calls is set up and
 * checked once more: OFFLINE, or FAILED with the reason. A live one stays live, and new calls use the new version
 * (calls already in progress keep theirs). Returns an error only when nothing was approved.
 */
export async function approveAgent(
  scope: OrgScope,
  id: string,
): Promise<{ error?: string }> {
  const found = await getAgent(scope, id);
  const reviewed = found && (await reviewDraft(scope, found));
  if (!reviewed) return { error: "Generate the agent with the builder first." };
  const [problem] = reviewed.problems;
  if (problem) return { error: `Not approved: ${problem.text}` };
  const { version } = reviewed;
  const hash = specHash(reviewed.spec);
  const unready = await runtimeProblem(scope, id, version.id);
  if (unready) return { error: `Not approved: ${unready}` };

  const frozen = await withOrg(scope.organizationId, async (tx) => {
    const now = await lockDraft(tx, id);
    // Approve exactly what was checked: not a draft that was edited (or approved) meanwhile.
    if (
      now?.version.id !== version.id ||
      now.version.state !== "draft" ||
      !now.version.spec ||
      specHash(now.version.spec) !== hash ||
      !approvable(now.agent.status)
    )
      return undefined;
    await tx
      .update(agentVersions)
      .set({
        state: "approved",
        specHash: hash,
        approvedBy: scope.userId,
        approvedAt: new Date(),
      })
      .where(eq(agentVersions.id, version.id));
    await tx
      .update(agents)
      .set({ deployedVersionId: version.id })
      .where(eq(agents.id, id));
    const { status } = now.agent;
    if (status === "DEGRADED")
      await transition(tx, id, status, "health_passed"); // the new version passed its check
    if (!live(status)) {
      await transition(tx, id, status, "approve");
      await transition(tx, id, "APPROVED", "provision");
    }
    await audit(tx, scope, "agent.approved", id, {
      version: version.number,
      specHash: hash,
    });
    return { live: live(status) };
  });
  if (!frozen)
    return {
      error: "The agent changed while it was being approved. Review it again.",
    };
  if (frozen.live) return {};

  // shortcut: setting up prepares nothing yet (browser calls need nothing of their own) and isn't retried, so a
  // dashboard stopped right here leaves the agent PROVISIONING; phone numbers (9.3) get set up here, with a retry.
  const unhealthy = await runtimeProblem(scope, id, version.id);
  await withOrg(scope.organizationId, (tx) =>
    unhealthy
      ? transition(tx, id, "PROVISIONING", "failed", unhealthy)
      : transition(tx, id, "PROVISIONING", "provisioned"),
  );
  return {};
}

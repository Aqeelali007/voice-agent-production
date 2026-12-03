import { validateWorkflow } from "@voice/agent-config";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";

import {
  AgentOverviewPresentation,
  type ReadinessStep,
} from "@/app/(app)/agents/[id]/(employee)/overview-presentation";
import { HealthCheck } from "@/app/(app)/agents/[id]/health-check";
import {
  activateAgentAction,
  deactivateAgentAction,
} from "@/app/(app)/agents/actions";
import { ConfirmButton } from "@/components/confirm-button";
import { PageBody } from "@/components/page";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { agentTypeLabel } from "@/lib/format";
import { getAgent } from "@/server/agents/agents";
import {
  type ApprovalPart,
  live,
  phoneAgentProblem,
  reviewDraft,
} from "@/server/agents/approval";
import { blockedReason } from "@/server/agents/lifecycle";
import { requireOrg } from "@/server/tenancy";

const WAITING = "Waiting for the employee to be generated.";

export async function generateMetadata({
  params,
}: PageProps<"/agents/[id]">): Promise<Metadata> {
  const { id } = await params;
  const parsed = z.uuid().safeParse(id);
  const found = parsed.success
    ? await getAgent(await requireOrg(), parsed.data)
    : undefined;
  return { title: found?.agent.name ?? "Agent" };
}

export default function OverviewPage({ params }: PageProps<"/agents/[id]">) {
  return (
    <PageBody>
      <Suspense fallback={<OverviewSkeleton />}>
        <Overview params={params} />
      </Suspense>
    </PageBody>
  );
}

export async function Overview({
  params,
}: Pick<PageProps<"/agents/[id]">, "params">) {
  const { id } = await params;
  const parsed = z.uuid().safeParse(id);
  if (!parsed.success) notFound();
  const scope = await requireOrg();
  const found = await getAgent(scope, parsed.data);
  if (!found) notFound();
  const [reviewed, phoneProblem] = await Promise.all([
    reviewDraft(scope, found),
    phoneAgentProblem(scope, parsed.data),
  ]);
  const { agent, versions, spec, voice, languages } = found;
  const base = `/agents/${agent.id}`;
  const goOnlineBlocked = blockedReason(agent.status, "activate");
  const problems = spec ? validateWorkflow(spec).length : 0;
  const draft = versions.find((v) => v.id === agent.draftVersionId);
  const inUse = versions.find((v) => v.id === agent.deployedVersionId);
  const isLive = live(agent.status);
  const activationReason = isLive
    ? undefined
    : (goOnlineBlocked ??
      (!inUse ? "Approve a version first." : undefined) ??
      phoneProblem);

  // What still keeps the agent from taking calls, from reviewDraft's problems; each row links to where it's fixed.
  const problemsOf = (part: ApprovalPart) =>
    reviewed?.problems.filter((p) => p.part === part).map((p) => p.text) ?? [];
  const step = (
    label: string,
    part: ApprovalPart,
    link?: Pick<ReadinessStep, "href" | "action">,
  ): ReadinessStep => {
    if (!reviewed) return { label, done: false, detail: WAITING };
    const [first, ...more] = problemsOf(part);
    return {
      label,
      done: !first,
      detail:
        first && (more.length ? `${first} (and ${more.length} more)` : first),
      ...link,
    };
  };
  const designed = Boolean(reviewed);
  const approved = Boolean(draft && inUse && draft.id === inUse.id);
  const hasKnowledge =
    Boolean(spec?.knowledge_sources.length) ||
    problemsOf("knowledge").length > 0;
  const training = { href: `${base}/training`, action: "Open Training" };
  const steps: ReadinessStep[] = [
    {
      label: "Describe and generate the employee",
      done: designed,
      detail: designed ? undefined : "Create the agent from its description.",
    },
    step("Finish the call script", "flow", {
      href: `${base}/flow`,
      action: "Open Call script",
    }),
    step("Choose a voice", "voice", {
      href: `${base}/voice`,
      action: "Open Voice",
    }),
    hasKnowledge
      ? step("Documents ready", "knowledge", training)
      : {
          label: "Add knowledge (optional)",
          done: false,
          optional: true,
          detail: designed
            ? "Upload documents it can answer from, such as price lists or FAQs."
            : WAITING,
          ...(designed && training),
        },
    ...(spec?.tools.length || problemsOf("tools").length
      ? [
          step("Connect actions", "tools", {
            href: `${base}/tools`,
            action: "Open Actions",
          }),
        ]
      : []),
    step("Voice runtime set up", "runtime"),
    {
      label: "Approve a version",
      done: designed && approved,
      ...(!designed
        ? { detail: WAITING }
        : !approved && {
            href: `${base}/review`,
            action: "Review",
            detail: reviewed!.problems.some((p) => p.part !== "design")
              ? "Fix the items above, then approve the draft."
              : (problemsOf("design")[0] ??
                "Every part checks out: approve the draft on the Review page."),
          }),
    },
    {
      label: "Go online",
      done: isLive,
      detail: isLive
        ? undefined
        : !designed
          ? WAITING
          : (activationReason ??
            "Use Go online above; it's checked once more before it takes calls."),
    },
  ];
  const statusControls = isLive ? (
    <ConfirmButton
      label="Take offline…"
      warning={`Take “${agent.name}” offline? It stops taking calls.`}
      confirmLabel="Take offline"
      pendingLabel="Taking offline…"
      action={deactivateAgentAction.bind(null, agent.id)}
    />
  ) : activationReason ? (
    <Button disabled aria-describedby="go-online-blocked">
      Go online
    </Button>
  ) : (
    <ConfirmButton
      variant="default"
      label="Go online…"
      warning={`Put “${agent.name}” online with version ${inUse!.number}? It's checked again first, then it takes calls.`}
      confirmLabel="Go online"
      pendingLabel="Checking…"
      action={activateAgentAction.bind(null, agent.id)}
    />
  );

  return (
    <AgentOverviewPresentation
      agent={agent}
      role={spec ? agentTypeLabel(spec.agent.type) : "Not set yet"}
      voice={voice}
      languages={languages}
      inUseVersion={inUse?.number ?? null}
      isLive={isLive}
      blockedReason={activationReason}
      purpose={spec?.agent.purpose ?? null}
      objectives={spec?.objectives ?? []}
      followsPrompt={Boolean(spec?.prompt)}
      workflowSteps={spec?.workflow.nodes.length ?? 0}
      workflowProblems={problems}
      actionCount={spec?.tools.length ?? 0}
      readiness={steps}
      statusControls={statusControls}
      healthControl={
        isLive ? <HealthCheck agentId={agent.id} status={agent.status} /> : null
      }
    />
  );
}

function OverviewSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading overview"
      className="mx-auto grid min-w-0 w-full max-w-6xl grid-cols-1 gap-5 pb-16"
    >
      <Skeleton className="h-80 rounded-xl" />
      <Skeleton className="h-64 rounded-xl" />
      <Skeleton className="h-16" />
    </div>
  );
}

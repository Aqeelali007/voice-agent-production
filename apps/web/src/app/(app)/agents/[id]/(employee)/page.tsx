import { validateWorkflow } from "@voice/agent-config";
import { CheckIcon, PencilRulerIcon } from "lucide-react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";

import { HealthCheck } from "@/app/(app)/agents/[id]/health-check";
import {
  activateAgentAction,
  deactivateAgentAction,
} from "@/app/(app)/agents/actions";
import { ButtonLink } from "@/components/button-link";
import { ConfirmButton } from "@/components/confirm-button";
import { PageBody } from "@/components/page";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardRows,
  CardTitle,
} from "@/components/ui/card";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { agentTypeLabel, formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";
import { getAgent } from "@/server/agents/agents";
import { live, reviewDraft } from "@/server/agents/approval";
import { blockedReason } from "@/server/agents/lifecycle";
import { getBuilder } from "@/server/builder/builder";
import { requireOrg } from "@/server/tenancy";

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
    <Suspense fallback={<OverviewSkeleton />}>
      <Overview params={params} />
    </Suspense>
  );
}

async function Overview({ params }: Pick<PageProps<"/agents/[id]">, "params">) {
  const { id } = await params;
  const parsed = z.uuid().safeParse(id);
  if (!parsed.success) notFound();
  const scope = await requireOrg();
  const [found, builder] = await Promise.all([
    getAgent(scope, parsed.data),
    getBuilder(scope, parsed.data),
  ]);
  if (!found) notFound();
  const reviewed = await reviewDraft(scope, found);
  const { agent, versions, spec, voice, languages } = found;
  const base = `/agents/${agent.id}`;
  const builderLink = builder && `${base}/builder`;
  const goOnlineBlocked = blockedReason(agent.status, "activate");
  const problems = spec ? validateWorkflow(spec).length : 0;
  const inUse = versions.find((v) => v.id === agent.deployedVersionId);
  const isLive = live(agent.status);
  const fine = (part: string) =>
    Boolean(reviewed) && !reviewed!.problems.some((p) => p.part === part);

  const steps = [
    {
      label: "Choose a voice",
      done: fine("voice"),
      href: `${base}/voice`,
      action: "Open Voice",
    },
    {
      label: "Pass the test scenarios",
      done: fine("tests"),
      href: `${base}/test`,
      action: "Open the tests",
    },
    {
      label: "Approve a version",
      done: Boolean(inUse),
      href: `${base}/review`,
      action: "Review",
    },
  ];
  const doneCount = steps.filter((s) => s.done).length;

  return (
    <PageBody>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
        <div className="flex min-w-0 flex-col gap-4">
          <Card>
            <CardHeader>
              <CardTitle>
                Going live · {doneCount} of {steps.length} done
              </CardTitle>
            </CardHeader>
            <CardRows>
              {steps.map((step) => (
                <li key={step.label} className="flex items-center gap-3">
                  <span
                    aria-hidden
                    className={cn(
                      "grid size-5 shrink-0 place-items-center rounded-full border",
                      step.done &&
                        "border-transparent bg-success-soft text-success",
                    )}
                  >
                    {step.done && <CheckIcon className="size-3.5" />}
                  </span>
                  <span
                    className={cn(
                      "flex-1",
                      step.done && "text-muted-foreground",
                    )}
                  >
                    {step.label}
                    <span className="sr-only">
                      {step.done ? ", done" : ", to do"}
                    </span>
                  </span>
                  <ButtonLink
                    href={step.href}
                    variant={step.done ? "ghost" : "outline"}
                    size="sm"
                  >
                    {step.action}
                  </ButtonLink>
                </li>
              ))}
            </CardRows>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Status</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <p className="text-muted-foreground">
                Employees take calls only after a version is approved and
                they&apos;re switched on.
              </p>
              {agent.statusReason && (
                <p role="status" className="text-destructive">
                  {agent.statusReason}
                </p>
              )}
              {inUse && (
                <p>
                  Version {inUse.number} is in use
                  {isLive ? " and takes calls." : "."}
                </p>
              )}
              {isLive ? (
                <>
                  <HealthCheck agentId={agent.id} status={agent.status} />
                  <ConfirmButton
                    label="Take offline…"
                    warning={`Take “${agent.name}” offline? It stops taking calls.`}
                    confirmLabel="Take offline"
                    pendingLabel="Taking offline…"
                    action={deactivateAgentAction.bind(null, agent.id)}
                  />
                </>
              ) : goOnlineBlocked || !inUse ? (
                <div className="flex flex-wrap items-center gap-3">
                  <Button disabled aria-describedby="go-online-blocked">
                    Go online
                  </Button>
                  <p id="go-online-blocked" className="text-muted-foreground">
                    {goOnlineBlocked ?? "Approve a version first."}
                  </p>
                </div>
              ) : (
                <ConfirmButton
                  variant="default"
                  label="Go online…"
                  warning={`Put “${agent.name}” online with version ${inUse.number}? It's checked again first, then it takes calls.`}
                  confirmLabel="Go online"
                  pendingLabel="Checking…"
                  action={activateAgentAction.bind(null, agent.id)}
                />
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>About</CardTitle>
            </CardHeader>
            <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 p-4">
              <dt className="text-muted-foreground">Role</dt>
              <dd>{spec ? agentTypeLabel(spec.agent.type) : "Not set yet"}</dd>
              <dt className="text-muted-foreground">Languages</dt>
              <dd>{languages.join(", ") || "Not set yet"}</dd>
              <dt className="text-muted-foreground">Voice</dt>
              <dd>{voice ?? "Not chosen yet"}</dd>
              <dt className="text-muted-foreground">Version in use</dt>
              <dd>{inUse ? `Version ${inUse.number}` : "None yet"}</dd>
              <dt className="text-muted-foreground">Created</dt>
              <dd>{formatDate(agent.createdAt)}</dd>
              <dt className="text-muted-foreground">Employee ID</dt>
              <dd className="font-mono text-xs leading-5 break-all">
                {agent.id}
              </dd>
            </dl>
          </Card>
        </div>

        <div className="flex min-w-0 flex-col gap-4">
          <Card>
            <CardHeader>
              <CardTitle>Quick actions</CardTitle>
            </CardHeader>
            <div className="grid grid-cols-2 gap-2 p-4">
              <ButtonLink href={`${base}/test`} variant="outline">
                Test it
              </ButtonLink>
              <ButtonLink href={`${base}/flow/simple`} variant="outline">
                Edit the script
              </ButtonLink>
              <ButtonLink href={`${base}/voice`} variant="outline">
                Change the voice
              </ButtonLink>
              <ButtonLink href={`/calls?agent=${agent.id}`} variant="outline">
                See its calls
              </ButtonLink>
            </div>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>What this employee does</CardTitle>
              {builderLink && (
                <CardAction>
                  <ButtonLink href={builderLink} variant="ghost" size="sm">
                    Builder
                  </ButtonLink>
                </CardAction>
              )}
            </CardHeader>
            {spec ? (
              <CardContent className="flex flex-col gap-3">
                <p>{spec.agent.purpose}</p>
                {spec.objectives.length > 0 && (
                  <ul className="list-disc pl-5">
                    {spec.objectives.map((o, i) => (
                      <li key={i}>{o}</li>
                    ))}
                  </ul>
                )}
                <p className="text-muted-foreground">
                  {spec.workflow.nodes.length} steps in its call script
                  {problems > 0 && (
                    <span className="text-destructive">
                      {" "}
                      · {problems} to fix
                    </span>
                  )}
                  {" · "}
                  {spec.tools.length} action
                  {spec.tools.length === 1 ? "" : "s"}
                </p>
              </CardContent>
            ) : (
              <Empty>
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <PencilRulerIcon />
                  </EmptyMedia>
                  <EmptyTitle>Not designed yet</EmptyTitle>
                  <EmptyDescription>
                    The AI builder designs the call script, voice and languages
                    from your description.
                  </EmptyDescription>
                </EmptyHeader>
                {builderLink && (
                  <EmptyContent>
                    <ButtonLink href={builderLink}>
                      Continue in the builder
                    </ButtonLink>
                  </EmptyContent>
                )}
              </Empty>
            )}
          </Card>
        </div>
      </div>
    </PageBody>
  );
}

function OverviewSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading overview"
      className="grid gap-4 p-4 md:p-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]"
    >
      <Skeleton className="h-64 rounded-xl" />
      <Skeleton className="h-64 rounded-xl" />
    </div>
  );
}

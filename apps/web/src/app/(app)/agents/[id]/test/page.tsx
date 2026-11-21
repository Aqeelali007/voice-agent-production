import { PencilRulerIcon } from "lucide-react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";

import { ScenarioTests } from "@/app/(app)/agents/[id]/test/scenario-tests";
import { TestConsole } from "@/app/(app)/agents/[id]/test/test-console";
import { AgentSetupProgress } from "@/app/(app)/agents/[id]/setup-progress";
import { ButtonLink } from "@/components/button-link";
import { PageBody, PageHeader } from "@/components/page";
import { StatusBadge } from "@/components/status-badge";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDateTime } from "@/lib/format";
import { getAgent } from "@/server/agents/agents";
import { RUNTIME_HELP, runtimeConfigured } from "@/server/runtime/session";
import { latestScenarioRun } from "@/server/scenarios/scenarios";
import { requireOrg } from "@/server/tenancy";

export const metadata: Metadata = { title: "Test" };

export default function TestPage({ params }: PageProps<"/agents/[id]/test">) {
  return (
    <Suspense
      fallback={
        <Skeleton
          role="status"
          aria-label="Loading the test console"
          className="m-4 h-96 rounded-xl md:m-6"
        />
      }
    >
      <Test params={params} />
    </Suspense>
  );
}

async function Test({
  params,
}: Pick<PageProps<"/agents/[id]/test">, "params">) {
  const { id } = await params;
  const parsed = z.uuid().safeParse(id);
  if (!parsed.success) notFound();
  const scope = await requireOrg();
  const found = await getAgent(scope, parsed.data);
  if (!found) notFound();
  const { agent, spec, versions } = found;
  const draft = versions.find((v) => v.id === agent.draftVersionId);
  const run = spec ? await latestScenarioRun(scope, agent.id, spec) : undefined;

  return (
    <>
      <PageHeader title={`${agent.name} · test`}>
        <StatusBadge status={agent.status} />
        <ButtonLink href={`/agents/${id}`} variant="outline" size="sm">
          Agent page
        </ButtonLink>
      </PageHeader>
      <AgentSetupProgress agentId={id} current="test" />
      <PageBody>
        {!spec ? (
          <Empty className="border">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <PencilRulerIcon />
              </EmptyMedia>
              <EmptyTitle>Not designed yet</EmptyTitle>
              <EmptyDescription>
                Generate the agent with the builder first, then test it here.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <div className="flex flex-col gap-4">
            <p className="text-muted-foreground">
              Tests the current draft{draft ? ` (v${draft.number})` : ""}: its
              call flow, voice, languages, knowledge and tools, exactly as a
              caller would meet them.
            </p>
            {!runtimeConfigured() && (
              <p role="note" className="rounded-lg border p-3">
                {RUNTIME_HELP}
              </p>
            )}
            <TestConsole
              agentId={id}
              languages={[spec.languages.primary, ...spec.languages.secondary]}
            />
            <ScenarioTests
              agentId={id}
              count={spec.test_scenarios.length}
              run={
                run && {
                  results: run.results,
                  current: run.current,
                  critical: run.critical,
                  ranAt: formatDateTime(run.createdAt),
                  ranAtIso: run.createdAt.toISOString(),
                }
              }
            />
          </div>
        )}
      </PageBody>
    </>
  );
}

import { PencilRulerIcon } from "lucide-react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";

import { TestConsole } from "@/app/(app)/agents/[id]/test/test-console";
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
import { getAgent } from "@/server/agents/agents";
import { RUNTIME_HELP, runtimeConfigured } from "@/server/runtime/session";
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

  return (
    <>
      <PageHeader title={`${agent.name} · test`}>
        <StatusBadge status={agent.status} />
        <ButtonLink href={`/agents/${id}`} variant="outline" size="sm">
          Agent page
        </ButtonLink>
      </PageHeader>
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
            <section
              aria-labelledby="testing-studio"
              className="flex flex-col gap-1"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <h2 id="testing-studio" className="text-lg font-semibold">
                  Conversational testing studio
                </h2>
                <span className="text-xs text-muted-foreground">
                  Current draft{draft ? ` · v${draft.number}` : ""}
                </span>
              </div>
              <p className="max-w-3xl text-sm text-muted-foreground">
                Test the current draft&apos;s call flow, voice, languages,
                knowledge and tools exactly as a caller would meet them.
              </p>
            </section>
            {!runtimeConfigured() && (
              <aside
                role="note"
                className="rounded-lg border border-warning/30 bg-warning-soft p-3"
              >
                <p className="text-sm font-medium">Runtime unavailable</p>
                <p className="mt-1 text-sm text-muted-foreground">
                  {RUNTIME_HELP}
                </p>
              </aside>
            )}
            <TestConsole
              agentId={id}
              languages={[spec.languages.primary, ...spec.languages.secondary]}
            />
          </div>
        )}
      </PageBody>
    </>
  );
}

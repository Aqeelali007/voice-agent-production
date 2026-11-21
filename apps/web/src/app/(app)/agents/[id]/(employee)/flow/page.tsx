import { PencilRulerIcon } from "lucide-react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";

import { FlowEditor } from "@/app/(app)/agents/[id]/flow/flow-editor";
import { FlowViewSwitch } from "@/app/(app)/agents/[id]/flow/view-switch";
import { AgentSetupProgress } from "@/app/(app)/agents/[id]/setup-progress";
import { ButtonLink } from "@/components/button-link";
import { PageBody } from "@/components/page";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { getAgent } from "@/server/agents/agents";
import { getBuilder } from "@/server/builder/builder";
import { requireOrg } from "@/server/tenancy";

export const metadata: Metadata = { title: "Call flow" };

export default function FlowPage({ params }: PageProps<"/agents/[id]/flow">) {
  return (
    <Suspense
      fallback={
        <Skeleton
          role="status"
          aria-label="Loading call flow"
          className="m-4 h-[70svh] rounded-xl md:m-6"
        />
      }
    >
      <Flow params={params} />
    </Suspense>
  );
}

async function Flow({
  params,
}: Pick<PageProps<"/agents/[id]/flow">, "params">) {
  const { id } = await params;
  const parsed = z.uuid().safeParse(id);
  if (!parsed.success) notFound();
  const scope = await requireOrg();
  const [found, builder] = await Promise.all([
    getAgent(scope, parsed.data),
    getBuilder(scope, parsed.data),
  ]);
  if (!found) notFound();
  const { spec } = found;

  return (
    <div className="flex flex-col lg:min-h-[36rem] lg:flex-1">
      <div className="flex shrink-0 flex-wrap items-center gap-2 px-4 pt-4 md:px-6">
        <p className="mr-auto text-muted-foreground">
          Every step of the call, as a map you can rearrange.
        </p>
        {spec && <FlowViewSwitch agentId={id} current="detailed" />}
        {builder && (
          <ButtonLink
            href={`/agents/${id}/builder`}
            variant="outline"
            size="sm"
          >
            Ask the AI builder
          </ButtonLink>
        )}
      </div>
      <AgentSetupProgress agentId={id} current="flow" />
      {spec ? (
        <FlowEditor agentId={id} spec={spec} />
      ) : (
        <PageBody>
          <Empty className="border">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <PencilRulerIcon />
              </EmptyMedia>
              <EmptyTitle>No call flow yet</EmptyTitle>
              <EmptyDescription>
                Describe the agent to the builder and generate it; its call flow
                appears here.
              </EmptyDescription>
            </EmptyHeader>
            {builder && (
              <EmptyContent>
                <ButtonLink href={`/agents/${id}/builder`}>
                  Open the builder
                </ButtonLink>
              </EmptyContent>
            )}
          </Empty>
        </PageBody>
      )}
    </div>
  );
}

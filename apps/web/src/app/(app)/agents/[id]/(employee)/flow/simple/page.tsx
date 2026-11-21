import { PencilRulerIcon } from "lucide-react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";

import { SimpleFlow } from "@/app/(app)/agents/[id]/flow/simple/simple-flow";
import { FlowViewSwitch } from "@/app/(app)/agents/[id]/flow/view-switch";
import { AgentSetupProgress } from "@/app/(app)/agents/[id]/setup-progress";
import { ButtonLink } from "@/components/button-link";
import { PageBody } from "@/components/page";
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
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
import { getAgent } from "@/server/agents/agents";
import { requireOrg } from "@/server/tenancy";

export const metadata: Metadata = { title: "Call script" };

export default function SimpleFlowPage({
  params,
}: PageProps<"/agents/[id]/flow/simple">) {
  return (
    <Suspense
      fallback={
        <Skeleton
          role="status"
          aria-label="Loading call flow"
          className="m-4 h-96 max-w-3xl rounded-xl md:m-6"
        />
      }
    >
      <Flow params={params} />
    </Suspense>
  );
}

async function Flow({
  params,
}: Pick<PageProps<"/agents/[id]/flow/simple">, "params">) {
  const { id } = await params;
  const parsed = z.uuid().safeParse(id);
  if (!parsed.success) notFound();
  const found = await getAgent(await requireOrg(), parsed.data);
  if (!found) notFound();
  const { spec } = found;
  const base = `/agents/${id}`;
  const opening = spec?.workflow.nodes.find(
    (n) => (n.type === "greeting" || n.type === "call_start") && n.say,
  )?.say;

  return (
    <>
      <AgentSetupProgress agentId={id} current="flow" />
      <PageBody>
        {spec ? (
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,20rem)]">
            <div className="flex min-w-0 flex-col gap-4">
              <Card>
                <CardHeader>
                  <CardTitle>Call script</CardTitle>
                  <span className="text-muted-foreground">
                    {spec.workflow.nodes.length} steps
                  </span>
                  <CardAction>
                    <FlowViewSwitch agentId={id} current="simple" />
                  </CardAction>
                </CardHeader>
                <CardContent className="grid gap-1">
                  <p className="text-xs font-medium tracking-wide text-muted-foreground">
                    OPENS WITH
                  </p>
                  <p className="text-lg leading-snug">
                    {opening ? (
                      `“${opening}”`
                    ) : (
                      <span className="text-muted-foreground">
                        No greeting written yet: open the Greeting step below.
                      </span>
                    )}
                  </p>
                </CardContent>
              </Card>
              <SimpleFlow agentId={id} spec={spec} />
            </div>
            <div className="flex min-w-0 flex-col gap-4">
              <Card className="bg-primary text-primary-foreground">
                <CardContent className="grid gap-3">
                  <h2 className="font-semibold">Change it by describing it</h2>
                  <p className="text-primary-foreground/80">
                    Tell the AI builder what to change, such as “ask for the
                    caller&apos;s area before booking”, and it rewrites the
                    script into a new draft.
                  </p>
                  <ButtonLink
                    href={`${base}/builder`}
                    variant="secondary"
                    className="w-fit"
                  >
                    Open the AI builder
                  </ButtonLink>
                </CardContent>
              </Card>
              <Card>
                <CardHeader>
                  <CardTitle>Rehearse</CardTitle>
                </CardHeader>
                <CardContent className="grid gap-3">
                  <p className="text-muted-foreground">
                    Type or talk to the draft to hear how it follows the script.
                  </p>
                  <ButtonLink
                    href={`${base}/test`}
                    variant="outline"
                    className="w-fit"
                  >
                    Open the test console
                  </ButtonLink>
                </CardContent>
              </Card>
            </div>
          </div>
        ) : (
          <Empty className="border">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <PencilRulerIcon />
              </EmptyMedia>
              <EmptyTitle>No call script yet</EmptyTitle>
              <EmptyDescription>
                Describe the employee to the builder and generate it; its call
                script appears here.
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <ButtonLink href={`${base}/builder`}>Open the builder</ButtonLink>
            </EmptyContent>
          </Empty>
        )}
      </PageBody>
    </>
  );
}

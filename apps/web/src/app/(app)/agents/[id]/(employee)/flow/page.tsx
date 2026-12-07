import { PencilRulerIcon } from "lucide-react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";

import { CallFlow } from "@/app/(app)/agents/[id]/flow/call-flow";
import type { NextStep } from "@/app/(app)/agents/[id]/flow/script-guide";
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
import { reviewDraft } from "@/server/agents/approval";
import { canManage } from "@/server/workspace";
import { requireOrg } from "@/server/tenancy";

export const metadata: Metadata = { title: "Call script" };

export default function FlowPage({ params }: PageProps<"/agents/[id]/flow">) {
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

export async function Flow({
  params,
}: Pick<PageProps<"/agents/[id]/flow">, "params">) {
  const { id } = await params;
  const parsed = z.uuid().safeParse(id);
  if (!parsed.success) notFound();
  const scope = await requireOrg();
  const found = await getAgent(scope, parsed.data);
  if (!found) notFound();
  const { spec } = found;
  const base = `/agents/${id}`;
  // The step after the script, from the draft's other approval problems (the editor checks the script live).
  const others =
    (spec && (await reviewDraft(scope, found)))?.problems.filter(
      (p) => p.part !== "flow",
    ) ?? [];
  const voice = others.find((p) => p.part === "voice");
  const next: NextStep = voice
    ? {
        href: `${base}/voice`,
        label: "Next: choose the voice",
        why: `The voice still needs attention: ${voice.text}`,
      }
    : others.length
      ? {
          href: `${base}/test`,
          label: "Next: rehearse in the test console",
          why: "Try a call against the draft. A few other parts still need work before it can be approved; the Review page lists them.",
        }
      : {
          href: `${base}/review`,
          label: "Next: review and approve",
          why: "Every part of the draft checks out. Rehearse it if you haven't, then approve it on the Review page so callers get it.",
        };

  return (
    <>
      <PageBody>
        {spec ? (
          <CallFlow
            agentId={id}
            spec={spec}
            next={next}
            editable={canManage(scope)}
          />
        ) : (
          <Empty className="border">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <PencilRulerIcon />
              </EmptyMedia>
              <EmptyTitle>No call script yet</EmptyTitle>
              <EmptyDescription>
                The script is generated when the agent is created.
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <ButtonLink href="/agents/new">Create an agent</ButtonLink>
            </EmptyContent>
          </Empty>
        )}
      </PageBody>
    </>
  );
}

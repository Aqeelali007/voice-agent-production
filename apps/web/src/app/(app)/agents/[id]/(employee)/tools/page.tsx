import { WrenchIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";

import { ToolsForm } from "@/app/(app)/agents/[id]/tools/tools-form";
import { ButtonLink } from "@/components/button-link";
import { PageBody } from "@/components/page";
import {
  Card,
  CardAction,
  CardHeader,
  CardRows,
  CardTitle,
} from "@/components/ui/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { getAgent } from "@/server/agents/agents";
import { listIntegrations } from "@/server/integrations/integrations";
import { requireOrg } from "@/server/tenancy";

export const metadata: Metadata = { title: "Actions" };

export default function ToolsPage({ params }: PageProps<"/agents/[id]/tools">) {
  return (
    <Suspense
      fallback={
        <Skeleton
          role="status"
          aria-label="Loading tools"
          className="m-4 h-96 max-w-2xl rounded-xl md:m-6"
        />
      }
    >
      <Tools params={params} />
    </Suspense>
  );
}

async function Tools({
  params,
}: Pick<PageProps<"/agents/[id]/tools">, "params">) {
  const { id } = await params;
  const parsed = z.uuid().safeParse(id);
  if (!parsed.success) notFound();
  const scope = await requireOrg();
  const [found, integrations] = await Promise.all([
    getAgent(scope, parsed.data),
    listIntegrations(scope),
  ]);
  if (!found) notFound();
  const { spec } = found;

  return (
    <PageBody>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,20rem)]">
        <div className="min-w-0">
          {spec?.tools.length ? (
            <div className="flex flex-col gap-6">
              <p className="max-w-2xl text-muted-foreground">
                What the agent can do during a call. Connect each tool to the
                API or webhook it calls; a tool that isn&apos;t connected
                can&apos;t run.{" "}
                <Link
                  href="/integrations/new"
                  className="underline underline-offset-2"
                >
                  Add an integration
                </Link>
                .
              </p>
              <ToolsForm
                agentId={id}
                tools={spec.tools}
                integrations={integrations.map((i) => ({
                  id: i.id,
                  label: `${i.name} · ${i.method} ${new URL(i.url).host}`,
                }))}
              />
            </div>
          ) : (
            <Empty className="border">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <WrenchIcon />
                </EmptyMedia>
                <EmptyTitle>No tools</EmptyTitle>
                <EmptyDescription>
                  {spec
                    ? "This agent only talks; the builder gave it no tools to call."
                    : "Generate the agent with the builder first."}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}
        </div>
        <Card className="h-fit">
          <CardHeader>
            <CardTitle>Connected systems</CardTitle>
            <CardAction>
              <ButtonLink href="/integrations/new" variant="ghost" size="sm">
                Add
              </ButtonLink>
            </CardAction>
          </CardHeader>
          {integrations.length ? (
            <CardRows>
              {integrations.map((i) => (
                <li key={i.id} className="grid gap-0.5">
                  <Link
                    href={`/integrations/${i.id}`}
                    className="w-fit font-medium underline-offset-2 hover:underline"
                  >
                    {i.name}
                  </Link>
                  <span className="truncate font-mono text-xs text-muted-foreground">
                    {i.method} {new URL(i.url).host}
                  </span>
                </li>
              ))}
            </CardRows>
          ) : (
            <p className="p-4 text-muted-foreground">
              No systems connected yet. Add an API or webhook the employee can
              call.
            </p>
          )}
        </Card>
      </div>
    </PageBody>
  );
}

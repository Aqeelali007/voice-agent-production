import { WrenchIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";

import { GetOnlineHint } from "@/app/(app)/agents/[id]/_components/get-online-hint";
import { ServiceCard } from "@/app/(app)/agents/[id]/tools/service-card";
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
import {
  listAgentServices,
  listAssignableNativeActions,
} from "@/server/agents/tools";
import { listIntegrations } from "@/server/integrations/integrations";
import { requireOrg } from "@/server/tenancy";
import { canManage } from "@/server/workspace";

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
  const [found, allIntegrations] = await Promise.all([
    getAgent(scope, parsed.data),
    listIntegrations(scope),
  ]);
  const integrations = allIntegrations.filter(
    (i) => i.provider === "custom_api",
  );
  if (!found) notFound();
  const { spec } = found;
  const services = spec ? await listAgentServices(scope, spec.tools) : [];
  const nativeChoices = spec ? await listAssignableNativeActions(scope) : [];
  const hasCustomTools = spec?.tools.some((tool) => !tool.action_id) ?? false;

  return (
    <PageBody>
      <GetOnlineHint agentId={id} part="tools" />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,20rem)]">
        <div className="min-w-0">
          {spec ? (
            <div className="flex flex-col gap-6">
              <p className="max-w-2xl text-muted-foreground">
                What the agent can do during a call. Each service appears once:
                connecting it gives this agent all of its actions. Changes go to
                the draft; approve the draft to use them on calls. A service
                that is disconnected or needs reconnecting can&apos;t run
                actions, even in an approved version.
              </p>
              <section className="flex flex-col gap-3">
                <h2 className="font-medium">Connected apps</h2>
                <ul className="divide-y rounded-xl border bg-card">
                  {services.map((service) => (
                    <ServiceCard
                      key={service.provider}
                      agentId={id}
                      service={service}
                      canManage={canManage(scope)}
                    />
                  ))}
                </ul>
              </section>
              {hasCustomTools && (
                <section className="flex flex-col gap-3">
                  <h2 className="font-medium">Custom API tools</h2>
                  <p className="max-w-2xl text-muted-foreground">
                    Connect each tool to the API or webhook it calls; a tool
                    that isn&apos;t connected can&apos;t run.{" "}
                    <Link
                      href="/integrations/new"
                      className="underline underline-offset-2"
                    >
                      Add a Custom API
                    </Link>
                    .
                  </p>
                  <ToolsForm
                    agentId={id}
                    tools={spec!.tools}
                    nativeChoices={nativeChoices.map((n) => ({
                      connectionId: n.connectionId,
                      actionId: n.actionId,
                      label: `${n.connectionLabel} · ${n.actionLabel}`,
                    }))}
                    integrations={integrations.map((i) => ({
                      id: i.id,
                      label: `${i.name} · ${i.method} ${new URL(i.url).host}`,
                    }))}
                  />
                </section>
              )}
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
            <CardTitle>Custom APIs</CardTitle>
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
              No Custom API yet. Add an API or webhook the employee can call.
            </p>
          )}
        </Card>
      </div>
    </PageBody>
  );
}

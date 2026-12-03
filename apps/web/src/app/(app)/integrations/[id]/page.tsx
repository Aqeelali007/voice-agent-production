import { ArrowLeftIcon, PlugIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";

import { deleteIntegrationAction } from "@/app/(app)/integrations/actions";
import { IntegrationForm } from "@/app/(app)/integrations/integration-form";
import { TestPanel } from "@/app/(app)/integrations/test-panel";
import { ButtonLink } from "@/components/button-link";
import { ConfirmButton } from "@/components/confirm-button";
import { SettingsCard } from "@/app/(app)/settings/settings-card";
import { PageBody, PageHeader } from "@/components/page";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDateTime } from "@/lib/format";
import { listExecutions } from "@/server/integrations/history";
import { getIntegration } from "@/server/integrations/integrations";
import { requireOrg } from "@/server/tenancy";

import { TestStatus } from "../test-status";
import { ExecutionHistory } from "./execution-history";

export const metadata: Metadata = { title: "Integration" };

export default function IntegrationPage({
  params,
}: PageProps<"/integrations/[id]">) {
  return (
    <Suspense
      fallback={
        <Skeleton
          role="status"
          aria-label="Loading integration"
          className="m-4 h-96 max-w-2xl rounded-xl md:m-6"
        />
      }
    >
      <Integration params={params} />
    </Suspense>
  );
}

async function Integration({
  params,
}: Pick<PageProps<"/integrations/[id]">, "params">) {
  const { id } = await params;
  const parsed = z.uuid().safeParse(id);
  if (!parsed.success) notFound();
  const scope = await requireOrg();
  const integration = await getIntegration(scope, parsed.data);
  if (!integration) notFound();
  const history = await listExecutions(scope, {
    integrationId: integration.id,
  });

  return (
    <>
      <PageHeader
        title={integration.name}
        icon={PlugIcon}
        description={
          <span className="font-mono text-xs">
            {integration.method} {integration.url}
          </span>
        }
      >
        <ButtonLink href="/integrations" variant="outline" size="sm">
          <ArrowLeftIcon data-icon="inline-start" aria-hidden />
          All integrations
        </ButtonLink>
      </PageHeader>
      <PageBody>
        <div className="flex min-w-0 max-w-2xl flex-col gap-4">
          <SettingsCard
            title="Settings"
            description="Where it is and how it signs in."
          >
            <IntegrationForm
              id={integration.id}
              hasSecret={integration.hasSecret}
              values={{
                name: integration.name,
                method: integration.method,
                url: integration.url,
                auth: integration.auth,
                authHeader: integration.authHeader ?? "",
              }}
            />
          </SettingsCard>
          <SettingsCard
            title="Test it"
            description={
              <>
                Calls the address for real, signed in, from the server. Once it
                works, go to your agent &gt; Tools to choose when it should use
                this.{" "}
                <Link href="/agents" className="underline underline-offset-2">
                  Choose an agent
                </Link>
                .
              </>
            }
            action={
              <TestStatus
                ok={integration.lastTestOk}
                at={integration.lastTestAt}
              />
            }
          >
            {integration.lastTestAt && integration.lastTestSummary && (
              <p
                className={
                  integration.lastTestOk
                    ? "rounded-lg border bg-muted/20 px-3 py-2 font-mono text-xs leading-5 wrap-break-word text-muted-foreground"
                    : "rounded-lg border border-destructive/25 bg-destructive-soft px-3 py-2 font-mono text-xs leading-5 wrap-break-word text-destructive"
                }
              >
                <span className="sr-only">
                  Last test, {formatDateTime(integration.lastTestAt)}:{" "}
                </span>
                {integration.lastTestSummary}
              </p>
            )}
            <TestPanel integrationId={integration.id} />
          </SettingsCard>
          <SettingsCard
            title="Recent actions"
            description="What agents did through this integration, newest first."
          >
            <ExecutionHistory rows={history} />
          </SettingsCard>
          <SettingsCard
            danger
            title="Delete integration"
            description="Tools connected to it stop working until you connect them again."
            footer={
              <>
                <span className="min-w-0 flex-1 text-xs">
                  Its saved sign-in is deleted too.
                </span>
                <ConfirmButton
                  label="Delete integration…"
                  warning={`Delete “${integration.name}” and its saved sign-in? Tools that use it can't run until they're connected again.`}
                  confirmLabel="Delete integration"
                  pendingLabel="Deleting…"
                  action={deleteIntegrationAction.bind(null, integration.id)}
                />
              </>
            }
          />
        </div>
      </PageBody>
    </>
  );
}

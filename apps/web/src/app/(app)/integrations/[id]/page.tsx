import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";

import { deleteIntegrationAction } from "@/app/(app)/integrations/actions";
import { IntegrationForm } from "@/app/(app)/integrations/integration-form";
import { TestPanel } from "@/app/(app)/integrations/test-panel";
import { ButtonLink } from "@/components/button-link";
import { ConfirmButton } from "@/components/confirm-button";
import { PageBody, PageHeader } from "@/components/page";
import { Section } from "@/components/section";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDateTime } from "@/lib/format";
import { getIntegration } from "@/server/integrations/integrations";
import { requireOrg } from "@/server/tenancy";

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
  const integration = await getIntegration(await requireOrg(), parsed.data);
  if (!integration) notFound();

  return (
    <>
      <PageHeader title={integration.name}>
        <ButtonLink href="/integrations" variant="outline" size="sm">
          All integrations
        </ButtonLink>
      </PageHeader>
      <PageBody>
        <div className="flex max-w-2xl flex-col gap-8">
          <Section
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
          </Section>
          <Section
            title="Test it"
            description="Calls the address for real, signed in, from the server."
          >
            {integration.lastTestAt && (
              <p
                className={
                  integration.lastTestOk
                    ? "text-muted-foreground"
                    : "text-destructive"
                }
              >
                Last test, {formatDateTime(integration.lastTestAt)}:{" "}
                {integration.lastTestSummary}
              </p>
            )}
            <TestPanel integrationId={integration.id} />
          </Section>
          <Section
            title="Delete integration"
            description="Tools connected to it stop working until you connect them again."
          >
            <ConfirmButton
              label="Delete integration…"
              warning={`Delete “${integration.name}” and its saved sign-in? Tools that use it can't run until they're connected again.`}
              confirmLabel="Delete integration"
              pendingLabel="Deleting…"
              action={deleteIntegrationAction.bind(null, integration.id)}
            />
          </Section>
        </div>
      </PageBody>
    </>
  );
}

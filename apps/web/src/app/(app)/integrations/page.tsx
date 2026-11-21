import { PlugIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { ButtonLink } from "@/components/button-link";
import { PageBody, PageHeader } from "@/components/page";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDateTime } from "@/lib/format";
import { listIntegrations } from "@/server/integrations/integrations";
import {
  CREDENTIALS_HELP,
  credentialsConfigured,
} from "@/server/integrations/secrets";
import { requireOrg } from "@/server/tenancy";

export const metadata: Metadata = { title: "Integrations" };

const SIGN_IN_LABELS = {
  none: "No sign-in",
  bearer: "Bearer token",
  header: "API key in a header",
};

export default function IntegrationsPage() {
  return (
    <>
      <PageHeader title="Integrations">
        <ButtonLink href="/integrations/new" size="sm">
          Add integration
        </ButtonLink>
      </PageHeader>
      <PageBody>
        <div className="flex max-w-4xl flex-col gap-6">
          <p className="text-muted-foreground">
            The APIs and webhooks your agents call during a call: to look up an
            order, book a slot or log a complaint. Connect them to an
            agent&apos;s tools on the agent&apos;s Tools page.
          </p>
          <Suspense
            fallback={
              <Skeleton
                role="status"
                aria-label="Loading integrations"
                className="h-40 rounded-xl"
              />
            }
          >
            <IntegrationList />
          </Suspense>
        </div>
      </PageBody>
    </>
  );
}

async function IntegrationList() {
  const list = await listIntegrations(await requireOrg());
  // Read per request: the key can be added without rebuilding.
  const keyNote = !credentialsConfigured() && (
    <p role="note" className="rounded-lg border p-3">
      {CREDENTIALS_HELP}
    </p>
  );
  if (list.length === 0)
    return (
      <>
        {keyNote}
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <PlugIcon />
            </EmptyMedia>
            <EmptyTitle>No integrations yet</EmptyTitle>
            <EmptyDescription>
              Add the address of an API or webhook your agent should call.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </>
    );
  return (
    <>
      {keyNote}
      <ul className="divide-y rounded-xl border bg-card">
        {list.map((i) => (
          <li key={i.id} className="flex flex-col gap-1 px-4 py-3">
            <Link
              href={`/integrations/${i.id}`}
              className="w-fit rounded-sm font-medium hover:underline"
            >
              {i.name}
            </Link>
            <p className="truncate font-mono text-xs text-muted-foreground">
              {i.method} {i.url}
            </p>
            <p className="text-xs text-muted-foreground">
              {SIGN_IN_LABELS[i.auth]}
              {i.lastTestAt && (
                <>
                  {" · last test "}
                  <span
                    className={i.lastTestOk ? undefined : "text-destructive"}
                  >
                    {i.lastTestOk ? "worked" : "failed"}
                  </span>
                  {` ${formatDateTime(i.lastTestAt)}`}
                </>
              )}
            </p>
          </li>
        ))}
      </ul>
    </>
  );
}

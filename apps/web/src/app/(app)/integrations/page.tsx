import {
  CalendarDaysIcon,
  ChevronRightIcon,
  KeyRoundIcon,
  PlugIcon,
  PlusIcon,
  MessageCircleIcon,
  Table2Icon,
  TriangleAlertIcon,
  UsersRoundIcon,
  WebhookIcon,
} from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { ButtonLink } from "@/components/button-link";
import { PageBody, PageHeader } from "@/components/page";
import { Badge } from "@/components/ui/badge";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { integrationCatalog } from "@/server/integrations/catalog";
import { listIntegrations } from "@/server/integrations/integrations";
import {
  CREDENTIALS_HELP,
  credentialsConfigured,
} from "@/server/integrations/secrets";
import {
  type ConnectionHealth,
  connectionHealth,
  HEALTH_LABEL,
} from "@/server/integrations/setup";
import { requireOrg } from "@/server/tenancy";

import { TestStatus } from "./test-status";

export const metadata: Metadata = { title: "Integrations" };

const SIGN_IN_LABELS = {
  none: "No sign-in",
  bearer: "Bearer token",
  header: "API key in a header",
};

const OAUTH_MESSAGES: Record<string, { ok: boolean; text: string }> = {
  connected: { ok: true, text: "Connected. Finish setup to start using it." },
  google_connected: {
    ok: true,
    text: "Google connected. Finish setup to start using it.",
  },
  reconnect_required: {
    ok: false,
    text: "The connection wasn't completed. Open the service below, connect again and approve every permission. Only workspace owners and admins can do this.",
  },
  google_reconnect: {
    ok: false,
    text: "Google wasn't connected. Open Google Calendar or Google Sheets below, choose Connect with Google again and approve every permission. Only workspace owners and admins can do this.",
  },
  google_denied: {
    ok: false,
    text: "Google access wasn't granted, so nothing was connected. You can try again any time.",
  },
  google_scope: {
    ok: false,
    text: "Google connected without every permission we need. Reconnect and approve all requested permissions.",
  },
  google_unavailable: {
    ok: false,
    text: "This integration is not available right now.",
  },
  error: { ok: false, text: "Something went wrong connecting. Try again." },
};

export default function IntegrationsPage({
  searchParams,
}: PageProps<"/integrations">) {
  return (
    <>
      <PageHeader
        title="Integrations"
        icon={PlugIcon}
        description="Connect the services your AI employees use during a call."
      >
        <ButtonLink href="/integrations/new" size="sm">
          <PlusIcon data-icon="inline-start" aria-hidden />
          Add Custom API
        </ButtonLink>
      </PageHeader>
      <PageBody>
        <div className="flex min-w-0 max-w-5xl flex-col gap-4">
          {/* searchParams is request data: read it inside Suspense so the page shell can prerender. */}
          <Suspense>
            <OAuthNotice searchParams={searchParams} />
          </Suspense>
          <p className="text-muted-foreground">
            Each service is connected once. Connect it from here or from an AI
            employee&apos;s Actions page, and all of its actions become that
            agent&apos;s capabilities once you approve its draft.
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
            <IntegrationMarketplace />
          </Suspense>
        </div>
      </PageBody>
    </>
  );
}

async function OAuthNotice({
  searchParams,
}: Pick<PageProps<"/integrations">, "searchParams">) {
  const oauth = (await searchParams).oauth;
  const notice = typeof oauth === "string" ? OAUTH_MESSAGES[oauth] : undefined;
  return (
    notice && (
      <p
        role={notice.ok ? "status" : "alert"}
        className="rounded-lg border px-3 py-2.5 text-sm"
      >
        {notice.text}
      </p>
    )
  );
}

export async function IntegrationMarketplace() {
  const list = await listIntegrations(await requireOrg());
  // Read per request: the key can be added without rebuilding.
  const keyNote = !credentialsConfigured() && (
    <p
      role="note"
      className="flex gap-2 rounded-lg border border-warning/30 bg-warning-soft px-3 py-2.5 text-sm leading-5"
    >
      <TriangleAlertIcon
        aria-hidden
        className="mt-0.5 size-4 shrink-0 text-warning"
      />
      <span className="min-w-0">{CREDENTIALS_HELP}</span>
    </p>
  );
  const nativeProviders = integrationCatalog.filter(
    (provider) =>
      provider.id !== "custom_api" &&
      provider.actions.some(
        (integrationAction) =>
          integrationAction.implementationState === "implemented",
      ),
  );
  const customApiRows = list.filter((item) => item.provider === "custom_api");

  return (
    <>
      {keyNote}
      <section aria-labelledby="available-integrations" className="min-w-0">
        <div className="mb-3 flex items-end justify-between gap-3">
          <div>
            <h2 id="available-integrations" className="text-lg">
              Available integrations
            </h2>
            <p className="text-sm text-muted-foreground">
              Native services available in Release 1.
            </p>
          </div>
          <span className="text-xs text-muted-foreground">
            {nativeProviders.length} services
          </span>
        </div>
        <ul
          className="grid gap-3 md:grid-cols-2 xl:grid-cols-3"
          aria-label="Available integration services"
        >
          {nativeProviders.map((provider) => {
            const connection = list.find(
              (item) => item.provider === provider.id,
            );
            const health = connectionHealth(connection);
            const ProviderIcon = providerIcon(provider.id);
            return (
              <li key={provider.id} className="min-w-0">
                <Link
                  href={`/integrations/connect/${provider.id}`}
                  className="group flex h-full min-h-44 flex-col rounded-xl border bg-card p-4 outline-none shadow-elevated transition-colors hover:border-foreground/20 hover:bg-muted/20 focus-visible:ring-3 focus-visible:ring-ring/50 motion-reduce:transition-none"
                >
                  <div className="flex items-start justify-between gap-3">
                    <span className="flex size-10 items-center justify-center rounded-lg border bg-muted">
                      <ProviderIcon
                        aria-hidden
                        className="size-5 text-foreground"
                      />
                    </span>
                    <Badge variant={statusVariant(health)}>
                      {HEALTH_LABEL[health]}
                    </Badge>
                  </div>
                  <h3 className="mt-4 text-base font-medium">
                    {provider.name}
                  </h3>
                  <p className="mt-1 min-h-10 text-sm leading-5 text-muted-foreground">
                    {provider.description}
                  </p>
                  <p className="mt-1 text-xs leading-4 text-muted-foreground">
                    {provider.actions
                      .filter((a) => a.implementationState === "implemented")
                      .map((a) => a.name)
                      .join(" · ")}
                  </p>
                  <span className="mt-auto flex items-center gap-1 pt-4 text-sm font-medium">
                    {connection ? "View setup" : "Set up"}
                    <ChevronRightIcon
                      aria-hidden
                      className="size-4 transition-transform motion-safe:group-hover:translate-x-0.5"
                    />
                  </span>
                </Link>
              </li>
            );
          })}
          <li className="min-w-0">
            <Link
              href="/integrations/new"
              className="group flex h-full min-h-44 flex-col rounded-xl border border-dashed bg-card p-4 outline-none transition-colors hover:border-foreground/30 hover:bg-muted/20 focus-visible:ring-3 focus-visible:ring-ring/50 motion-reduce:transition-none"
            >
              <span className="flex size-10 items-center justify-center rounded-lg border bg-muted">
                <WebhookIcon aria-hidden className="size-5" />
              </span>
              <h3 className="mt-4 text-base font-medium">Custom API</h3>
              <p className="mt-1 min-h-10 text-sm leading-5 text-muted-foreground">
                Connect a customer API or webhook with a saved endpoint and
                sign-in.
              </p>
              <span className="mt-auto flex items-center gap-1 pt-4 text-sm font-medium">
                Add Custom API
                <ChevronRightIcon
                  aria-hidden
                  className="size-4 transition-transform motion-safe:group-hover:translate-x-0.5"
                />
              </span>
            </Link>
          </li>
        </ul>
      </section>

      <section
        aria-labelledby="integration-list"
        className="min-w-0 overflow-hidden rounded-xl border bg-card shadow-elevated"
      >
        <div className="flex items-center justify-between gap-3 border-b px-4 py-3">
          <h2 id="integration-list">Saved Custom APIs</h2>
          <span className="text-xs text-muted-foreground tabular-nums">
            {customApiRows.length} saved
          </span>
        </div>
        {customApiRows.length ? (
          <ul className="divide-y">
            {customApiRows.map((i) => (
              <li key={i.id} className="min-w-0">
                <Link
                  href={`/integrations/${i.id}`}
                  className="group grid min-w-0 gap-2 px-4 py-3 outline-none transition-colors hover:bg-muted/40 focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/50 motion-reduce:transition-none sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:gap-4"
                >
                  <span className="grid min-w-0 gap-1">
                    <span className="truncate font-medium">{i.name}</span>
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="shrink-0 rounded-sm border bg-muted px-1.5 font-mono text-[0.6875rem] leading-4 font-medium">
                        {i.method}
                      </span>
                      <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">
                        {i.url}
                      </span>
                    </span>
                    <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <KeyRoundIcon aria-hidden className="size-3.5 shrink-0" />
                      {SIGN_IN_LABELS[i.auth]}
                    </span>
                  </span>
                  <span className="flex min-w-0 items-center gap-3 sm:justify-end">
                    <TestStatus ok={i.lastTestOk} at={i.lastTestAt} />
                    <ChevronRightIcon
                      aria-hidden
                      className="ml-auto size-4 shrink-0 text-muted-foreground transition-transform group-hover:text-foreground motion-safe:group-hover:translate-x-0.5 sm:ml-0"
                    />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <Empty className="border-0 shadow-none">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <WebhookIcon />
              </EmptyMedia>
              <EmptyTitle>No Custom API connections</EmptyTitle>
              <EmptyDescription>
                Add an endpoint and optional sign-in for services not in the
                native catalog.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
      </section>
    </>
  );
}

function providerIcon(provider: string) {
  if (provider === "google_calendar") return CalendarDaysIcon;
  if (provider === "google_sheets") return Table2Icon;
  if (provider === "whatsapp") return MessageCircleIcon;
  return UsersRoundIcon;
}

function statusVariant(health: ConnectionHealth) {
  if (health === "ready") return "success" as const;
  if (health === "disconnected" || health === "not_connected")
    return "secondary" as const;
  return "warning" as const;
}

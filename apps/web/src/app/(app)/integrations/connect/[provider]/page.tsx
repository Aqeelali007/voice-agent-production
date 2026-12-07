import { ArrowLeftIcon, CheckIcon, PlugIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";

import { googleIntegrationClient } from "@/env";
import { SettingsCard } from "@/app/(app)/settings/settings-card";
import { ButtonLink } from "@/components/button-link";
import { PageBody, PageHeader } from "@/components/page";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { ExecutionHistory } from "@/app/(app)/integrations/[id]/execution-history";
import { listExecutions } from "@/server/integrations/history";
import { integrationCatalog } from "@/server/integrations/catalog";
import { bookingRulesOf } from "@/server/integrations/providers/google-calendar";
import {
  oauthClientStatus,
  oauthRedirectUri,
} from "@/server/integrations/oauth-clients";
import { listIntegrations } from "@/server/integrations/integrations";
import { parseColumnConfig } from "@/server/integrations/providers/google-sheets-columns";
import { integrationSetupComplete } from "@/server/integrations/setup";
import { requireOrg } from "@/server/tenancy";
import { canManage } from "@/server/workspace";
import { INTEGRATION_PROVIDER_IDS } from "@/server/integrations/types";

import { ClientForm } from "./client-form";
import { DisconnectButton, SetupForm } from "./setup-form";
import { WhatsAppForm } from "./whatsapp-form";

export const metadata: Metadata = { title: "Connect integration" };

export default function ConnectIntegrationPage({
  params,
  searchParams,
}: PageProps<"/integrations/connect/[provider]">) {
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
      <ProviderFromParams params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function ProviderFromParams({
  params,
  searchParams,
}: Pick<
  PageProps<"/integrations/connect/[provider]">,
  "params" | "searchParams"
>) {
  // The agent whose Actions page sent the user here: its draft gets this service's actions once it's ready.
  const agent = z.uuid().safeParse((await searchParams).agent);
  return (
    <IntegrationConnect
      provider={(await params).provider}
      agentId={agent.success ? agent.data : undefined}
    />
  );
}

export async function IntegrationConnect({
  provider,
  agentId,
}: {
  provider: string;
  agentId?: string;
}) {
  const parsed = INTEGRATION_PROVIDER_IDS.find((id) => id === provider);
  if (!parsed || parsed === "custom_api") notFound();
  const definition = integrationCatalog.find((item) => item.id === parsed);
  if (!definition) notFound();

  const scope = await requireOrg();
  const connections = await listIntegrations(scope);
  const connection = connections.find((item) => item.provider === parsed);
  const whatsapp = parsed === "whatsapp";
  const google = parsed === "google_calendar" || parsed === "google_sheets";
  // Google is the platform's own OAuth app; only Zoho needs the workspace's saved credentials.
  const client =
    parsed === "zoho_crm"
      ? await oauthClientStatus(scope, parsed)
      : { saved: false, region: undefined };
  const configured = google ? Boolean(googleIntegrationClient()) : client.saved;
  const history = connection
    ? await listExecutions(scope, { integrationId: connection.id })
    : [];
  const status = connection?.connectionStatus;
  const manager = canManage(scope);
  const setupDone = connection ? integrationSetupComplete(connection) : false;
  const needsSetup = status === "connected" && !setupDone;
  const settings = connection?.connectionSettings ?? {};
  const formProvider = google ? parsed : undefined;
  const connectHref =
    parsed === "zoho_crm"
      ? `/api/integrations/zoho/start${agentId ? `?agent=${agentId}` : ""}`
      : `/api/integrations/google/start?provider=${parsed}${agentId ? `&agent=${agentId}` : ""}`; // unused for WhatsApp
  const actionLabel =
    status === "needs_reconnect" || status === "error"
      ? `Reconnect ${definition.name}`
      : connection
        ? `Reconnect ${definition.name}`
        : `Connect ${definition.name}`;

  return (
    <>
      <PageHeader
        title={definition.name}
        icon={PlugIcon}
        description={definition.description}
      >
        <ButtonLink href="/integrations" variant="outline" size="sm">
          <ArrowLeftIcon data-icon="inline-start" aria-hidden />
          All integrations
        </ButtonLink>
      </PageHeader>
      <PageBody>
        <div className="flex min-w-0 max-w-2xl flex-col gap-4">
          <SettingsCard
            title="Connection"
            description={
              whatsapp
                ? "Use your own WhatsApp provider account. The key is stored encrypted and never shown again."
                : google
                  ? "Sign in with your Google account and approve access. You never need to enter keys or credentials."
                  : "Use your business account to authorize only the permissions below."
            }
            action={
              <Badge variant={needsSetup ? "warning" : statusVariant(status)}>
                {needsSetup
                  ? "Setup incomplete"
                  : connectionStatusLabel(status)}
              </Badge>
            }
            footer={
              whatsapp ? (
                manager ? (
                  connection &&
                  status !== "disconnected" && (
                    <DisconnectButton integrationId={connection.id} />
                  )
                ) : (
                  <p className="text-sm text-muted-foreground">
                    Only owners and admins can connect or change this.
                  </p>
                )
              ) : configured ? (
                <div className="flex flex-wrap items-center gap-3">
                  {manager ? (
                    <ButtonLink href={connectHref} size="sm">
                      {google && <GoogleLogo />}
                      {google
                        ? `${connection ? "Reconnect" : "Connect"} with Google`
                        : actionLabel}
                    </ButtonLink>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      Only owners and admins can connect or change this.
                    </p>
                  )}
                  {manager && connection && status !== "disconnected" && (
                    <DisconnectButton integrationId={connection.id} />
                  )}
                </div>
              ) : (
                <p role="status" className="text-sm text-muted-foreground">
                  {google
                    ? "This integration is not available right now."
                    : manager
                      ? "Save your app credentials below, then connect."
                      : "An owner or admin must add the app credentials first."}
                </p>
              )
            }
          >
            <p className="text-sm leading-6 text-muted-foreground">
              {whatsapp
                ? "Nothing is sent until an agent using this service is approved, and each message needs the caller's confirmation."
                : google
                  ? `You will be sent to Google to approve access to ${
                      parsed === "google_calendar"
                        ? "check availability and create, move or cancel events on your calendars"
                        : "read and edit your spreadsheets"
                    }. You can revoke it any time at myaccount.google.com/permissions. Agents only get these capabilities when you connect them from the agent's Actions page and approve the draft.`
                  : "Connecting leaves this page and opens the provider's authorization flow. Agents only get these capabilities when you connect them from the agent's Actions page and approve the draft."}
            </p>
          </SettingsCard>
          {manager && whatsapp && (
            <SettingsCard
              title="WhatsApp setup"
              description={
                connection && status === "connected" && setupDone ? (
                  <>
                    Connected. Now open your agent &gt; Actions to add it.{" "}
                    <Link
                      href="/agents"
                      className="underline underline-offset-2"
                    >
                      Choose an agent
                    </Link>
                    .
                  </>
                ) : (
                  "Required before agents can use this service."
                )
              }
            >
              <WhatsAppForm
                saved={Boolean(connection)}
                initial={settings}
                agentId={agentId}
              />
            </SettingsCard>
          )}
          {manager && parsed === "zoho_crm" && (
            <SettingsCard
              title="Your app credentials"
              description={
                configured
                  ? "Saved. The secret is stored encrypted and is never shown again."
                  : "Step 1. Connect with your own Zoho app."
              }
            >
              <p className="mb-4 text-sm leading-6 text-muted-foreground">
                In your Zoho API Console, create an OAuth client (web
                application) and add this exact redirect URI, then paste its
                client ID and secret here:
              </p>
              <code className="mb-4 block break-all rounded-md border bg-muted px-3 py-2 text-xs">
                {oauthRedirectUri(parsed)}
              </code>
              <ClientForm
                provider={parsed}
                saved={configured}
                region={client.region}
              />
            </SettingsCard>
          )}
          {formProvider && connection && status === "connected" && (
            <SettingsCard
              title="Setup"
              description={
                setupDone
                  ? "Ready. Add it to an agent from that agent's Actions page."
                  : "Required before agents can use this service."
              }
            >
              {manager ? (
                <SetupForm
                  integrationId={connection.id}
                  provider={formProvider}
                  agentId={agentId}
                  initial={{
                    calendarId: strSetting(settings.calendarId),
                    bookingRules: bookingRulesOf(settings),
                    spreadsheetId: strSetting(settings.spreadsheetId),
                    sheetName: strSetting(settings.sheetName),
                    range: strSetting(settings.range),
                    mapping: parseMapping(settings.columnMapping),
                    columns: parseColumns(settings.columnConfig),
                  }}
                />
              ) : (
                <p className="text-sm text-muted-foreground">
                  Ask an owner or admin to finish setup.
                </p>
              )}
            </SettingsCard>
          )}
          <SettingsCard
            title="Capabilities"
            description="Connecting gives an agent all of these; you can switch individual ones off on its Actions page."
          >
            <ul className="divide-y rounded-lg border">
              {definition.actions
                .filter(
                  (action) => action.implementationState === "implemented",
                )
                .map((action) => (
                  <li
                    key={action.id}
                    className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-3 p-3"
                  >
                    <CheckIcon
                      aria-hidden
                      className="mt-0.5 size-4 text-success"
                    />
                    <div className="min-w-0">
                      <p className="font-medium">{action.name}</p>
                      <p className="text-sm leading-5 text-muted-foreground">
                        {action.description}
                      </p>
                    </div>
                    <Badge variant="secondary">
                      {accessLabel(action.access)}
                    </Badge>
                  </li>
                ))}
            </ul>
          </SettingsCard>
          {connection && (
            <SettingsCard
              title="Recent actions"
              description="What agents did through this connection, newest first."
            >
              <ExecutionHistory rows={history} />
            </SettingsCard>
          )}
        </div>
      </PageBody>
    </>
  );
}

function GoogleLogo() {
  return (
    <svg aria-hidden viewBox="0 0 48 48" className="size-4">
      <path
        fill="#EA4335"
        d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.9 6.1C12.4 13.6 17.7 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 3-2.3 5.5-4.8 7.2l7.5 5.8c4.4-4.1 7.1-10.1 7.1-17.5z"
      />
      <path
        fill="#FBBC05"
        d="M10.5 28.7a14.5 14.5 0 0 1 0-9.4l-7.9-6.1a24 24 0 0 0 0 21.6l7.9-6.1z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.5-5.8c-2.1 1.4-4.9 2.3-8.4 2.3-6.3 0-11.6-4.1-13.5-9.8l-7.9 6.1C6.5 42.6 14.6 48 24 48z"
      />
    </svg>
  );
}

function connectionStatusLabel(
  status:
    "connected" | "disconnected" | "needs_reconnect" | "error" | undefined,
) {
  if (status === "connected") return "Connected";
  if (status === "needs_reconnect") return "Needs reconnect";
  if (status === "error") return "Connection error";
  if (status === "disconnected") return "Disconnected";
  return "Not connected";
}

function statusVariant(
  status:
    "connected" | "disconnected" | "needs_reconnect" | "error" | undefined,
) {
  if (status === "connected") return "success" as const;
  if (status === "needs_reconnect" || status === "error")
    return "warning" as const;
  return "secondary" as const;
}

function accessLabel(access: "read" | "write" | "method_dependent") {
  if (access === "read") return "Read";
  if (access === "write") return "Write";
  return "Method-dependent";
}

function strSetting(value: unknown) {
  return typeof value === "string" ? value : undefined;
}

function parseColumns(value: unknown) {
  const config = parseColumnConfig(value);
  return config && { headerRow: config.headerRow, columns: config.columns };
}

function parseMapping(value: unknown): Record<string, string> | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, string>)
      : undefined;
  } catch {
    return undefined;
  }
}

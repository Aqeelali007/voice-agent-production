import {
  ActivityIcon,
  CodeIcon,
  KeyRoundIcon,
  PlusIcon,
  WebhookIcon,
} from "lucide-react";
import type { Metadata } from "next";
import { Suspense } from "react";

import { EmptyState } from "@/components/empty-state";
import { NotConnectedButton } from "@/components/not-connected";
import { PageBody, PageHeader } from "@/components/page";
import { ListSkeleton } from "@/components/page-skeleton";
import { SampleBadge } from "@/components/sample-badge";
import { SignedIn } from "@/components/signed-in";
import {
  Card,
  CardContent,
  CardHeader,
  CardRows,
  CardTitle,
} from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { SAMPLE_DEVELOPERS } from "@/lib/sample/data";

import { CopyButton, Quickstart } from "./quickstart";

export const metadata: Metadata = { title: "Developers" };

const NO_KEYS =
  "API keys arrive with the public API, which isn't available for your workspace yet.";
const NO_WEBHOOKS =
  "Webhooks arrive with the public API, which isn't available for your workspace yet.";

const createKey = (variant: "default" | "outline" = "outline") => (
  <NotConnectedButton size="sm" variant={variant} what={NO_KEYS}>
    <PlusIcon data-icon="inline-start" aria-hidden />
    Create key
  </NotConnectedButton>
);
const addWebhook = (variant: "default" | "outline" = "outline") => (
  <NotConnectedButton size="sm" variant={variant} what={NO_WEBHOOKS}>
    <PlusIcon data-icon="inline-start" aria-hidden />
    Add webhook
  </NotConnectedButton>
);

const DOCS = [
  "Authentication",
  "Start a call",
  "Read call results",
  "Webhook events",
];

export default function DevelopersPage() {
  const { apiKeys, webhooks, baseUrl } = SAMPLE_DEVELOPERS;
  // Requests and errors aren't measured yet: a dash and a note, not a zero that reads as measured.
  const glance: { label: string; value: string | number; note?: string }[] = [
    { label: "API keys", value: apiKeys.length },
    { label: "Webhooks", value: webhooks.length },
    { label: "Requests, 24 h", value: "–", note: "Not connected yet" },
    { label: "Errors, 24 h", value: "–", note: "Not connected yet" },
  ];
  return (
    <>
      <PageHeader
        title="Developers"
        description="API keys, webhooks and API activity."
        icon={CodeIcon}
      >
        <SampleBadge />
      </PageHeader>
      <PageBody>
        <Suspense fallback={<ListSkeleton label="Loading developers" aside />}>
          <SignedIn>
            <Tabs defaultValue="overview">
              <TabsList aria-label="Developers">
                <TabsTrigger value="overview">Overview</TabsTrigger>
                <TabsTrigger value="keys">API keys</TabsTrigger>
                <TabsTrigger value="webhooks">Webhooks</TabsTrigger>
                <TabsTrigger value="activity">API activity</TabsTrigger>
              </TabsList>

              <TabsContent
                value="overview"
                className="grid items-start gap-4 lg:grid-cols-[1fr_20rem]"
              >
                <div className="flex min-w-0 flex-col gap-4">
                  <Card>
                    <CardHeader>
                      <CardTitle>Getting started</CardTitle>
                    </CardHeader>
                    <CardRows>
                      {[
                        {
                          title: "Create an API key",
                          text: "Keys let your own systems talk to your workspace.",
                          action: createKey("default"),
                        },
                        {
                          title: "Start your first call",
                          text: "Send one request, like the quickstart below.",
                        },
                        {
                          title: "Get results by webhook",
                          text: "We post each call's outcome to your URL when it ends.",
                          action: addWebhook(),
                        },
                      ].map((row, i) => (
                        <li key={row.title} className="flex items-center gap-3">
                          <span
                            aria-hidden
                            className="flex size-6 shrink-0 items-center justify-center rounded-full border text-xs"
                          >
                            {i + 1}
                          </span>
                          <div className="min-w-0 flex-1">
                            <p className="font-medium">{row.title}</p>
                            <p className="text-muted-foreground">{row.text}</p>
                          </div>
                          {row.action}
                        </li>
                      ))}
                    </CardRows>
                  </Card>
                  <Quickstart />
                </div>

                <div className="flex flex-col gap-4">
                  <Card>
                    <CardHeader>
                      <CardTitle>Base URL</CardTitle>
                    </CardHeader>
                    <CardContent className="flex items-center gap-2">
                      <code className="min-w-0 flex-1 truncate font-mono text-xs">
                        {baseUrl}
                      </code>
                      <CopyButton text={baseUrl} label="Copy base URL" />
                    </CardContent>
                  </Card>
                  <Card>
                    <CardHeader>
                      <CardTitle>At a glance</CardTitle>
                    </CardHeader>
                    <CardContent>
                      <dl className="grid grid-cols-2 gap-3">
                        {glance.map((g) => (
                          <div key={g.label} className="rounded-lg border p-3">
                            <dt className="text-xs text-muted-foreground">
                              {g.label}
                            </dt>
                            <dd className="text-xl font-semibold">{g.value}</dd>
                            {g.note && (
                              <dd className="text-xs text-muted-foreground">
                                {g.note}
                              </dd>
                            )}
                          </div>
                        ))}
                      </dl>
                    </CardContent>
                  </Card>
                  <Card>
                    <CardHeader>
                      <CardTitle>Docs</CardTitle>
                      <span className="ml-auto text-xs text-muted-foreground">
                        Coming soon
                      </span>
                    </CardHeader>
                    <CardRows>
                      {DOCS.map((d) => (
                        <li key={d} className="text-muted-foreground">
                          {d}
                        </li>
                      ))}
                    </CardRows>
                  </Card>
                </div>
              </TabsContent>

              <TabsContent value="keys">
                <EmptyState
                  icon={KeyRoundIcon}
                  title="No API keys yet"
                  text="Create a key to call the API from your own systems. You'll see it once, so keep it safe."
                  action={createKey("default")}
                />
              </TabsContent>
              <TabsContent value="webhooks">
                <EmptyState
                  icon={WebhookIcon}
                  title="No webhooks yet"
                  text="Add a URL and we'll post each call's outcome to it when the call ends."
                  action={addWebhook("default")}
                />
              </TabsContent>
              <TabsContent value="activity">
                <EmptyState
                  icon={ActivityIcon}
                  title="No API requests yet"
                  text="Each request to the API is listed here with its status, so you can spot errors."
                />
              </TabsContent>
            </Tabs>
          </SignedIn>
        </Suspense>
      </PageBody>
    </>
  );
}

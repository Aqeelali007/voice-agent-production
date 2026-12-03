import {
  ChartColumnIcon,
  InboxIcon,
  ListOrderedIcon,
  PhoneOutgoingIcon,
  PlugIcon,
  PlusIcon,
  UserPlusIcon,
  ZapIcon,
} from "lucide-react";
import type { Metadata } from "next";
import { Suspense } from "react";

import { ButtonLink } from "@/components/button-link";
import { EmptyState } from "@/components/empty-state";
import { NotConnectedButton } from "@/components/not-connected";
import { PageBody, PageHeader } from "@/components/page";
import { ListSkeleton } from "@/components/page-skeleton";
import { SampleBadge } from "@/components/sample-badge";
import { SignedIn } from "@/components/signed-in";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { SAMPLE_LEAD_SOURCES } from "@/lib/sample/data";

export const metadata: Metadata = { title: "Instant leads" };

const NEEDS_SOURCES =
  "Lead sources (your website forms, ads and CRM) and phone calling aren't connected to your workspace yet.";

const HOW_IT_WORKS = [
  {
    icon: PlugIcon,
    title: "Connect a source",
    text: "Your website form, ads or CRM sends each new lead here.",
  },
  {
    icon: ZapIcon,
    title: "We call in seconds",
    text: "Your instant-lead employee rings them while they're still interested.",
  },
  {
    icon: InboxIcon,
    title: "Results land in Leads",
    text: "Each call's outcome and what the lead said, ready for your team.",
  },
];

const connect = (
  <NotConnectedButton variant="default" what={NEEDS_SOURCES}>
    <PlusIcon data-icon="inline-start" aria-hidden />
    Connect a source
  </NotConnectedButton>
);

export default function InstantLeadsPage() {
  return (
    <>
      <PageHeader
        title="Instant leads"
        description="Call new leads within seconds of them signing up."
        icon={ZapIcon}
      >
        <SampleBadge />
        {connect}
      </PageHeader>
      <PageBody>
        <Suspense fallback={<ListSkeleton label="Loading instant leads" />}>
          <SignedIn>
            <div className="flex flex-col gap-4">
              <div className="flex flex-wrap items-center gap-3 rounded-xl border border-dashed p-4">
                <span className="flex size-9 items-center justify-center rounded-lg bg-primary text-primary-foreground">
                  <UserPlusIcon aria-hidden className="size-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="font-medium">Add an instant-lead employee</p>
                  <p className="text-muted-foreground">
                    It calls each new lead as soon as they arrive. Describe the
                    job and the builder sets it up.
                  </p>
                </div>
                <ButtonLink href="/agents/new" variant="outline" size="sm">
                  Hire an employee
                </ButtonLink>
              </div>

              <Card>
                <CardHeader>
                  <CardTitle>How instant leads work</CardTitle>
                </CardHeader>
                <CardContent>
                  <ol className="grid gap-4 md:grid-cols-3">
                    {HOW_IT_WORKS.map(({ icon: Icon, title, text }, i) => (
                      <li key={title} className="flex gap-3">
                        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border bg-muted">
                          <Icon aria-hidden className="size-4" />
                        </span>
                        <div>
                          <p className="font-medium">
                            {i + 1}. {title}
                          </p>
                          <p className="text-muted-foreground">{text}</p>
                        </div>
                      </li>
                    ))}
                  </ol>
                </CardContent>
              </Card>

              <Tabs defaultValue="activity">
                <TabsList aria-label="Instant leads">
                  <TabsTrigger value="activity">Activity</TabsTrigger>
                  <TabsTrigger value="analytics">Analytics</TabsTrigger>
                  <TabsTrigger value="queue">Queue</TabsTrigger>
                  <TabsTrigger value="sources">Sources</TabsTrigger>
                </TabsList>
                <TabsContent value="activity">
                  <EmptyState
                    icon={PhoneOutgoingIcon}
                    title="No instant calls yet"
                    text="Every call to a new lead shows up here as it happens."
                    action={connect}
                  />
                </TabsContent>
                <TabsContent value="analytics">
                  <EmptyState
                    icon={ChartColumnIcon}
                    title="Nothing to measure yet"
                    text="How fast leads were called and how many answered appear after your first instant lead."
                  />
                </TabsContent>
                <TabsContent value="queue">
                  <EmptyState
                    icon={ListOrderedIcon}
                    title="The queue is empty"
                    text="Leads waiting for a call, for example outside calling hours, wait here."
                  />
                </TabsContent>
                <TabsContent value="sources">
                  {SAMPLE_LEAD_SOURCES.length === 0 && (
                    <EmptyState
                      icon={PlugIcon}
                      title="No lead sources connected"
                      text="Connect a website form, an ad account or your CRM to start."
                      action={connect}
                    />
                  )}
                </TabsContent>
              </Tabs>
            </div>
          </SignedIn>
        </Suspense>
      </PageBody>
    </>
  );
}

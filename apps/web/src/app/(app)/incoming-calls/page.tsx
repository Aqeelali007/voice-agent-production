import {
  ArrowRightIcon,
  CheckIcon,
  MessageSquareIcon,
  PhoneIncomingIcon,
  PhoneMissedIcon,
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
import { Badge } from "@/components/ui/badge";
import { Card, CardHeader, CardRows, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatSeconds } from "@/lib/format";
import {
  SAMPLE_AGENT,
  SAMPLE_CALLS,
  SAMPLE_INCOMING_SETUP,
} from "@/lib/sample/data";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Incoming calls" };

// Getting a number links to Phone numbers; the other setup steps that need telephony explain that instead.
const NOT_CONNECTED: Record<string, string> = {
  hours:
    "Opening hours apply to a phone number, and phone numbers aren't connected yet.",
};

const when = (daysAgo: number, time: string) =>
  `${daysAgo === 0 ? "Today" : `${daysAgo} days ago`}, ${time}`;

export default function IncomingCallsPage() {
  const done = SAMPLE_INCOMING_SETUP.filter((s) => s.done).length;
  return (
    <>
      <PageHeader
        title="Incoming calls"
        description="Who answers your numbers, and when."
        icon={PhoneIncomingIcon}
      >
        <SampleBadge />
        <Badge variant="warning">Not answering yet</Badge>
      </PageHeader>
      <PageBody>
        <Suspense fallback={<ListSkeleton label="Loading incoming calls" />}>
          <SignedIn>
            <div className="flex flex-col gap-4">
              <Card>
                <CardHeader>
                  <CardTitle>Start answering calls</CardTitle>
                  <span className="ml-auto text-xs text-muted-foreground">
                    {done} of {SAMPLE_INCOMING_SETUP.length} done
                  </span>
                </CardHeader>
                <CardRows>
                  {SAMPLE_INCOMING_SETUP.map((step, i) => (
                    <li key={step.id} className="flex items-center gap-3">
                      <span
                        aria-hidden
                        className={cn(
                          "flex size-6 shrink-0 items-center justify-center rounded-full border text-xs",
                          step.done &&
                            "border-transparent bg-success-soft text-success",
                        )}
                      >
                        {step.done ? <CheckIcon className="size-3.5" /> : i + 1}
                      </span>
                      <span
                        className={cn(
                          "flex-1",
                          step.done && "text-muted-foreground",
                        )}
                      >
                        {step.title}
                        <span className="sr-only">
                          {step.done ? ", done" : ", to do"}
                        </span>
                      </span>
                      {!step.done && step.id === "number" && (
                        <ButtonLink href="/numbers" variant="outline" size="sm">
                          Set up
                        </ButtonLink>
                      )}
                      {!step.done && NOT_CONNECTED[step.id] && (
                        <NotConnectedButton
                          size="sm"
                          what={NOT_CONNECTED[step.id]}
                        >
                          Set up
                        </NotConnectedButton>
                      )}
                    </li>
                  ))}
                </CardRows>
              </Card>

              <Tabs defaultValue="overview">
                <TabsList aria-label="Incoming calls">
                  <TabsTrigger value="overview">Overview</TabsTrigger>
                  <TabsTrigger value="calls">Calls</TabsTrigger>
                  <TabsTrigger value="messages">Messages</TabsTrigger>
                  <TabsTrigger value="missed">Missed callers</TabsTrigger>
                </TabsList>
                <TabsContent
                  value="overview"
                  className="grid gap-4 lg:grid-cols-2"
                >
                  <Card>
                    <CardHeader>
                      <CardTitle>Who answers</CardTitle>
                    </CardHeader>
                    <CardRows>
                      <li className="flex items-center gap-3">
                        <span
                          aria-hidden
                          className="flex size-8 items-center justify-center rounded-lg bg-primary text-sm font-medium text-primary-foreground"
                        >
                          {SAMPLE_AGENT.name[0]}
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="font-medium">{SAMPLE_AGENT.name}</p>
                          <p className="text-muted-foreground">
                            {SAMPLE_AGENT.role} · {SAMPLE_AGENT.language}
                          </p>
                        </div>
                        <Badge variant="info">{SAMPLE_AGENT.status}</Badge>
                      </li>
                    </CardRows>
                  </Card>
                  <Card>
                    <CardHeader>
                      <CardTitle>Which number rings whom</CardTitle>
                    </CardHeader>
                    <CardRows>
                      <li className="flex flex-wrap items-center gap-2">
                        <span className="font-mono">{SAMPLE_AGENT.number}</span>
                        <ArrowRightIcon
                          aria-hidden
                          className="size-4 text-muted-foreground"
                        />
                        <span className="sr-only">rings</span>
                        <span className="font-medium">{SAMPLE_AGENT.name}</span>
                        <span className="ml-auto text-xs text-muted-foreground">
                          Open 24/7
                        </span>
                      </li>
                    </CardRows>
                  </Card>
                </TabsContent>
                <TabsContent value="calls">
                  <Card>
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Caller</TableHead>
                          <TableHead>Outcome</TableHead>
                          <TableHead>Talk time</TableHead>
                          <TableHead className="text-right">When</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {SAMPLE_CALLS.map((c) => (
                          <TableRow key={c.id}>
                            <TableCell>
                              <p className="font-medium">{c.contact}</p>
                              <p className="text-xs text-muted-foreground">
                                {c.summary}
                              </p>
                            </TableCell>
                            <TableCell>
                              <Badge
                                variant={
                                  c.outcome === "Qualified"
                                    ? "success"
                                    : "warning"
                                }
                              >
                                {c.outcome}
                              </Badge>
                            </TableCell>
                            <TableCell>
                              {formatSeconds(c.talkSeconds)}
                            </TableCell>
                            <TableCell className="text-right text-muted-foreground">
                              {when(c.daysAgo, c.time)}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </Card>
                </TabsContent>
                <TabsContent value="messages">
                  <EmptyState
                    icon={MessageSquareIcon}
                    title="No messages yet"
                    text="Voicemails and texts callers leave for your team show up here."
                  />
                </TabsContent>
                <TabsContent value="missed">
                  <EmptyState
                    icon={PhoneMissedIcon}
                    title="No missed callers"
                    text="Anyone who rang while every line was busy appears here, so you can call them back."
                  />
                </TabsContent>
              </Tabs>
            </div>
          </SignedIn>
        </Suspense>
      </PageBody>
    </>
  );
}

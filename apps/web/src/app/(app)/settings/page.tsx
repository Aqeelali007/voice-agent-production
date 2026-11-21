import { PlugIcon, SettingsIcon } from "lucide-react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { DeleteAccount } from "@/app/(app)/settings/delete-account";
import { RetentionForm } from "@/app/(app)/settings/retention-form";
import { ButtonLink } from "@/components/button-link";
import { PageBody, PageHeader } from "@/components/page";
import { SampleBadge } from "@/components/sample-badge";
import { Section } from "@/components/section";
import { buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { SAMPLE_CALLS } from "@/lib/sample/data";
import { cn } from "@/lib/utils";
import { auth } from "@/server/auth";
import { requireOrg } from "@/server/tenancy";
import { callRetention, canManage } from "@/server/workspace";

import { ConsentLog, DoNotCallList } from "./sample-tabs";

export const metadata: Metadata = { title: "Settings" };

// Account & security, Privacy & data (except its consent log) and Credentials are real; Remembered callers,
// the do-not-call list and the consent log are sample data until they have a backend.

export default function SettingsPage() {
  return (
    <>
      <PageHeader
        title="Settings"
        description="Your account, your workspace's data, and who gets called."
        icon={SettingsIcon}
      />
      <PageBody>
        <Tabs defaultValue="account" className="max-w-4xl">
          <TabsList aria-label="Settings">
            <TabsTrigger value="account">Account & security</TabsTrigger>
            <TabsTrigger value="privacy">Privacy & data</TabsTrigger>
            <TabsTrigger value="callers">Remembered callers</TabsTrigger>
            <TabsTrigger value="dnc">Do-not-call list</TabsTrigger>
            <TabsTrigger value="credentials">Credentials</TabsTrigger>
          </TabsList>

          <TabsContent value="account" className="flex flex-col gap-6">
            <Section
              title="Account"
              description="You sign in with this Google account."
            >
              <Suspense fallback={<Skeleton className="h-10 w-64" />}>
                <Account />
              </Suspense>
            </Section>
            <Section
              title="Delete account"
              description="Removes your account and the data in workspaces only you belong to."
            >
              <DeleteAccount />
            </Section>
          </TabsContent>

          <TabsContent value="privacy" className="flex flex-col gap-6">
            <Suspense fallback={<Skeleton className="h-40 w-full" />}>
              <Workspace />
            </Suspense>
            <ConsentLog />
          </TabsContent>

          <TabsContent value="callers">
            <RememberedCallers />
          </TabsContent>

          <TabsContent value="dnc">
            <DoNotCallList />
          </TabsContent>

          <TabsContent value="credentials">
            <Section
              title="Credentials"
              description="Logins and keys your employees use to reach your other tools."
            >
              <p className="text-muted-foreground">
                They&apos;re saved with each integration, kept encrypted and
                never shown again after you save them.
              </p>
              <ButtonLink href="/integrations" variant="outline" className="w-fit">
                <PlugIcon data-icon="inline-start" aria-hidden />
                Open integrations
              </ButtonLink>
            </Section>
          </TabsContent>
        </Tabs>
      </PageBody>
    </>
  );
}

async function Account() {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");
  return (
    <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2">
      <dt className="text-muted-foreground">Name</dt>
      <dd>{session.user.name}</dd>
      <dt className="text-muted-foreground">Email</dt>
      <dd className="break-all">{session.user.email}</dd>
    </dl>
  );
}

/** The workspace's call retention and data export, which its owners and admins manage. */
async function Workspace() {
  const scope = await requireOrg();
  const [days, manager] = [await callRetention(scope), canManage(scope)];
  return (
    <>
      <Section
        title="Call records"
        description="Transcripts, details and summaries of calls, test calls included."
      >
        {manager ? (
          <RetentionForm days={days} />
        ) : (
          <p>
            Kept {days === null ? "until deleted" : `for ${days} days`}. The
            workspace&apos;s owners and admins can change this.
          </p>
        )}
      </Section>
      <Section
        title="Export data"
        description="Everything in this workspace as one JSON file: agents and their versions, builder conversations, document details (not the files), facts, integrations (without their secrets), calls, test runs and activity."
      >
        {manager ? (
          <a
            href="/api/export"
            download
            className={cn(buttonVariants({ variant: "outline" }), "w-fit")}
          >
            Download workspace data
          </a>
        ) : (
          <p>The workspace&apos;s owners and admins can export it.</p>
        )}
      </Section>
    </>
  );
}

/** Callers the employees recognise next time, with what they remember (sample). */
function RememberedCallers() {
  const callers = SAMPLE_CALLS.filter((c) => Object.keys(c.captured).length > 0);
  return (
    <Card>
      <CardHeader>
        <div className="grid gap-0.5">
          <CardTitle className="flex items-center gap-2">
            Remembered callers <SampleBadge />
          </CardTitle>
          <CardDescription>
            When they call again, your employees greet them by name and pick up where they left off.
          </CardDescription>
        </div>
      </CardHeader>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Caller</TableHead>
            <TableHead>What&apos;s remembered</TableHead>
            <TableHead className="text-right">Last call</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {callers.map((c) => (
            <TableRow key={c.id}>
              <TableCell>
                <p className="font-medium">{c.contact}</p>
                <p className="font-mono text-xs text-muted-foreground">{c.phone}</p>
              </TableCell>
              <TableCell className="whitespace-normal">
                {Object.entries(c.captured)
                  .map(([field, value]) => `${field}: ${value}`)
                  .join(" · ")}
              </TableCell>
              <TableCell className="text-right text-muted-foreground">
                {c.daysAgo === 0 ? "Today" : `${c.daysAgo} days ago`}, {c.time}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Card>
  );
}

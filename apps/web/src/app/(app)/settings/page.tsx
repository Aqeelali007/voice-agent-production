import {
  DownloadIcon,
  HashIcon,
  LockIcon,
  PlugIcon,
  SettingsIcon,
} from "lucide-react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { DeleteAccount } from "@/app/(app)/settings/delete-account";
import { RetentionForm } from "@/app/(app)/settings/retention-form";
import { ButtonLink } from "@/components/button-link";
import { PageBody, PageHeader } from "@/components/page";
import { SampleBadge } from "@/components/sample-badge";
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
import { SettingsCard } from "./settings-card";

export const metadata: Metadata = { title: "Settings" };

// Account & security, Privacy & data (except its consent log) and Credentials are real, and Phone line points to
// Phone numbers (/numbers), the one place for the workspace's numbers; Remembered callers,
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
        <Tabs defaultValue="account" className="min-w-0 w-full max-w-4xl">
          <TabsList aria-label="Settings">
            <TabsTrigger value="account">Account & security</TabsTrigger>
            <TabsTrigger value="privacy">Privacy & data</TabsTrigger>
            <TabsTrigger value="phone">Phone line</TabsTrigger>
            <TabsTrigger value="callers">Remembered callers</TabsTrigger>
            <TabsTrigger value="dnc">Do-not-call list</TabsTrigger>
            <TabsTrigger value="credentials">Credentials</TabsTrigger>
          </TabsList>

          <TabsContent value="account" className="flex flex-col gap-4">
            <SettingsCard
              title="Account"
              description="You sign in with this Google account."
            >
              <Suspense
                fallback={<Skeleton className="h-16 w-full max-w-md" />}
              >
                <Account />
              </Suspense>
            </SettingsCard>
            <SettingsCard
              danger
              title="Delete account"
              description="Removes your account and the data in workspaces only you belong to."
              footer={
                <>
                  <span className="min-w-0 flex-1 text-xs">
                    This can&apos;t be undone.
                  </span>
                  <DeleteAccount />
                </>
              }
            />
          </TabsContent>

          <TabsContent value="privacy" className="flex flex-col gap-4">
            <Suspense fallback={<Skeleton className="h-40 w-full" />}>
              <Workspace />
            </Suspense>
            <ConsentLog />
          </TabsContent>

          <TabsContent value="phone">
            <SettingsCard
              title="Phone line"
              description="Your numbers, getting one from us, and connecting your own Vobiz account."
              footer={
                <>
                  <span className="min-w-0 flex-1 text-xs">
                    All of it is on Phone numbers.
                  </span>
                  <ButtonLink href="/numbers" variant="outline" size="sm">
                    <HashIcon data-icon="inline-start" aria-hidden />
                    Open phone numbers
                  </ButtonLink>
                </>
              }
            />
          </TabsContent>

          <TabsContent value="callers">
            <RememberedCallers />
          </TabsContent>

          <TabsContent value="dnc">
            <DoNotCallList />
          </TabsContent>

          <TabsContent value="credentials">
            <SettingsCard
              title="Credentials"
              description="Logins and keys your employees use to reach your other tools."
              footer={
                <>
                  <span className="flex min-w-0 flex-1 items-center gap-1.5 text-xs">
                    <LockIcon aria-hidden className="size-3.5 shrink-0" />
                    Saved with each integration, kept encrypted and never shown
                    again after you save them.
                  </span>
                  <ButtonLink href="/integrations" variant="outline" size="sm">
                    <PlugIcon data-icon="inline-start" aria-hidden />
                    Open integrations
                  </ButtonLink>
                </>
              }
            />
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
    <dl className="grid min-w-0 divide-y rounded-lg border">
      {[
        ["Name", session.user.name],
        ["Email", session.user.email],
      ].map(([label, value]) => (
        <div
          key={label}
          className="grid min-w-0 gap-1 px-3 py-2.5 sm:grid-cols-[8rem_minmax(0,1fr)] sm:gap-4"
        >
          <dt className="text-xs font-medium text-muted-foreground sm:text-sm sm:font-normal">
            {label}
          </dt>
          <dd className="min-w-0 break-all">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The workspace's call retention and data export, which its owners and admins manage. */
async function Workspace() {
  const scope = await requireOrg();
  const [days, manager] = [await callRetention(scope), canManage(scope)];
  return (
    <>
      <SettingsCard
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
      </SettingsCard>
      <SettingsCard
        title="Export data"
        description="Everything in this workspace as one JSON file: agents and their versions, builder conversations, document details (not the files), facts, integrations (without their secrets), calls, test runs and activity."
        footer={
          manager ? (
            <>
              <span className="min-w-0 flex-1 text-xs">
                One <span className="font-mono">.json</span> file, secrets left
                out.
              </span>
              <a
                href="/api/export"
                download
                className={cn(
                  buttonVariants({ variant: "outline", size: "sm" }),
                )}
              >
                <DownloadIcon data-icon="inline-start" aria-hidden />
                Download workspace data
              </a>
            </>
          ) : (
            <p className="text-xs">
              The workspace&apos;s owners and admins can export it.
            </p>
          )
        }
      />
    </>
  );
}

/** Callers the employees recognise next time, with what they remember (sample). */
function RememberedCallers() {
  const callers = SAMPLE_CALLS.filter(
    (c) => Object.keys(c.captured).length > 0,
  );
  return (
    <Card>
      <CardHeader>
        <div className="grid gap-0.5">
          <CardTitle className="flex items-center gap-2">
            Remembered callers <SampleBadge />
          </CardTitle>
          <CardDescription>
            When they call again, your employees greet them by name and pick up
            where they left off.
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
                <p className="font-mono text-xs text-muted-foreground">
                  {c.phone}
                </p>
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

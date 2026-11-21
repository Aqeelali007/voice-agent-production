import {
  ArrowRightIcon,
  BookOpenIcon,
  ChartColumnIcon,
  CheckIcon,
  HouseIcon,
  type LucideIcon,
  MessagesSquareIcon,
  PlugIcon,
  PlusIcon,
  UsersRoundIcon,
} from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { ButtonLink } from "@/components/button-link";
import { PageBody, PageHeader } from "@/components/page";
import { StatTiles } from "@/components/stat-tiles";
import { formatDateTime, formatSeconds } from "@/lib/format";
import { homeSteps } from "@/lib/home-setup";
import { cn } from "@/lib/utils";
import { listAgents, overview } from "@/server/agents/agents";
import { STATUS_INFO } from "@/server/agents/lifecycle";
import { callAnalytics } from "@/server/calls/analytics";
import { listCalls } from "@/server/calls/calls";
import { requireOrg } from "@/server/tenancy";

import { HomeSkeleton } from "./home-skeleton";

export const metadata: Metadata = { title: "Home" };

const VERBS: Record<string, string> = {
  "agent.created": "created",
  "agent.duplicated": "created a copy:",
  "agent.archived": "deleted",
  "agent.approved": "approved",
  "agent.version_restored": "restored an earlier version of",
  "agent.activated": "put online",
  "agent.activation_failed": "couldn't put online",
  "agent.deactivated": "took offline",
  "agent.version_deployed": "changed the version in use of",
  "workspace.retention_changed": "changed how long call records are kept",
  "workspace.exported": "exported the workspace's data",
  "agent.designed": "designed",
  "agent.flow_edited": "edited the call flow of",
  "agent.voice_changed": "changed the voice or languages of",
  "agent.tools_connected": "connected the tools of",
  "integration.created": "added an integration",
  "integration.updated": "changed an integration",
  "integration.deleted": "deleted an integration",
  "document.uploaded": "uploaded a document",
  "document.deleted": "deleted a document",
};

/** The hero's headline and line for the next step to do. */
const NEXT = {
  hire: {
    title: "Hire your first AI employee",
    text: "Describe the job in your own words. The builder asks about anything else it needs.",
    cta: "Hire an employee",
  },
  setup: {
    title: "Finish setting up your employee",
    text: "Answer the builder's questions, check the call flow and voice, test it, then approve it.",
    cta: "Continue setup",
  },
  online: {
    title: "Put your employee online",
    text: "Once it's approved, put it online so it can start taking calls.",
    cta: "Open employees",
  },
  call: {
    title: "Ready for your first real call",
    text: "Calls from callers on the phone show up in Conversations as they happen.",
    cta: "Open conversations",
  },
};

const SHORTCUTS: { href: string; title: string; text: string; icon: LucideIcon }[] = [
  { href: "/agents/new", title: "Hire an employee", text: "Start from a template or your own words.", icon: PlusIcon },
  { href: "/agents", title: "All employees", text: "Set up, test and put them online.", icon: UsersRoundIcon },
  { href: "/calls", title: "Conversations", text: "Every call with its transcript and summary.", icon: MessagesSquareIcon },
  { href: "/analytics", title: "Performance", text: "How calls are going over time.", icon: ChartColumnIcon },
  { href: "/knowledge", title: "Knowledge", text: "Documents and facts your employees answer from.", icon: BookOpenIcon },
  { href: "/integrations", title: "Integrations", text: "Connect the tools your employees use on calls.", icon: PlugIcon },
];

export default function HomePage() {
  return (
    <>
      <PageHeader
        title="Home"
        description="Your setup, your calls, and where to go next."
        icon={HouseIcon}
      />
      <PageBody>
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-8">
          <Suspense fallback={<HomeSkeleton />}>
            <Home />
          </Suspense>
        </div>
      </PageBody>
    </>
  );
}

async function Home() {
  const scope = await requireOrg();
  const [agents, { activity }, recent, month] = await Promise.all([
    listAgents(scope),
    overview(scope),
    listCalls(scope),
    callAnalytics(scope, { days: 30 }),
  ]);
  // Test calls from the dashboard are browser calls; a real caller comes in over the phone.
  // shortcut: looks at the newest 100 calls only; a workspace whose real calls are all older shows the preview.
  const realCall = recent.some((c) => c.channel === "phone");
  const steps = homeSteps({
    agents: agents.map((a) => ({ status: a.status, group: STATUS_INFO[a.status].group })),
    realCall,
  });
  const next = steps.find((s) => !s.done);
  const hero = next
    ? { ...NEXT[next.id], href: next.href }
    : {
        title: "Your employees are taking calls",
        text: "See how they're doing, and what callers asked for.",
        cta: "See performance",
        href: "/analytics",
      };

  return (
    <>
      <section
        aria-labelledby="hero"
        className="flex flex-col items-center gap-4 rounded-2xl border bg-card px-6 py-10 text-center shadow-xs"
      >
        <h2 id="hero" className="text-2xl font-semibold tracking-tight text-balance">
          {hero.title}
        </h2>
        <p className="max-w-md text-muted-foreground text-balance">{hero.text}</p>
        <ButtonLink href={hero.href} size="lg">
          {hero.cta}
          <ArrowRightIcon data-icon="inline-end" aria-hidden />
        </ButtonLink>
        <ol aria-label="Setup" className="mt-2 flex flex-wrap justify-center gap-2">
          {steps.map((step, i) => (
            <li key={step.id}>
              <Link
                href={step.href}
                aria-current={step === next ? "step" : undefined}
                className={cn(
                  "inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50",
                  step.done && "border-transparent bg-success-soft text-success hover:bg-success-soft",
                  step === next && "border-foreground",
                )}
              >
                {step.done ? (
                  <CheckIcon aria-hidden className="size-3.5" />
                ) : (
                  <span aria-hidden className="grid size-4 place-items-center rounded-full border text-[0.625rem]">
                    {i + 1}
                  </span>
                )}
                {step.label}
                <span className="sr-only">{step.done ? ", done" : ", to do"}</span>
              </Link>
            </li>
          ))}
        </ol>
        <p className="text-xs text-muted-foreground">
          {agents.length} employee{agents.length === 1 ? "" : "s"} ·{" "}
          {month.calls} call{month.calls === 1 ? "" : "s"} in the last 30 days, test calls included
        </p>
      </section>

      {realCall ? (
        <section aria-labelledby="calls" className="flex flex-col gap-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 id="calls" className="font-semibold">
              Calls in the last 30 days
            </h2>
            <Link href="/analytics" className="rounded-sm text-sm underline underline-offset-4">
              Performance
            </Link>
          </div>
          <StatTiles
            tiles={[
              { label: "Calls", value: month.calls },
              { label: "Talk time", value: formatSeconds(month.totalSeconds) },
              { label: "Successful", value: month.successful },
              { label: "Failed", value: month.failed },
            ]}
          />
        </section>
      ) : (
        <PreviewIllustration />
      )}

      <section aria-labelledby="shortcuts" className="flex flex-col gap-3">
        <h2 id="shortcuts" className="font-semibold">
          Jump back in
        </h2>
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {SHORTCUTS.map(({ href, title, text, icon: Icon }) => (
            <li key={href}>
              <Link
                href={href}
                className="flex h-full gap-3 rounded-xl border bg-card p-4 shadow-xs outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground">
                  <Icon aria-hidden className="size-4" />
                </span>
                <span className="grid gap-0.5">
                  <span className="font-medium">{title}</span>
                  <span className="text-muted-foreground">{text}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="activity" className="flex flex-col gap-3">
        <h2 id="activity" className="font-semibold">
          Recent activity
        </h2>
        {activity.length === 0 ? (
          <p className="rounded-xl border border-dashed p-6 text-center text-muted-foreground">
            Nothing yet. Hire an employee to get started.
          </p>
        ) : (
          <ul className="divide-y rounded-xl border bg-card">
            {activity.map((entry) => (
              <li key={entry.id} className="flex flex-wrap items-baseline gap-x-2 px-4 py-3">
                <span className="font-medium">{entry.actor ?? "Someone"}</span>
                <span className="text-muted-foreground">{VERBS[entry.action] ?? entry.action}</span>
                {entry.agent &&
                  (entry.agentStatus === "ARCHIVED" ? (
                    <span>{entry.agent}</span>
                  ) : (
                    <Link href={`/agents/${entry.agentId}`} className="rounded-sm hover:underline">
                      {entry.agent}
                    </Link>
                  ))}
                <time dateTime={entry.at.toISOString()} className="ml-auto text-xs text-muted-foreground">
                  {formatDateTime(entry.at)}
                </time>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

// Fixed bar heights for the picture only: no numbers, nothing that reads as data.
const BARS = [30, 45, 38, 60, 52, 70, 64, 80, 72, 88, 76, 92];

/** A blurred, number-free picture of the performance page until real calls come in. */
function PreviewIllustration() {
  return (
    <section aria-labelledby="preview" className="relative overflow-hidden rounded-2xl border bg-card">
      <div aria-hidden className="grid gap-4 p-6 blur-[3px] select-none">
        <div className="grid grid-cols-4 gap-3">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="grid gap-2 rounded-xl border p-3">
              <div className="h-2 w-12 rounded-full bg-muted" />
              <div className="h-5 w-16 rounded-md bg-muted-foreground/30" />
            </div>
          ))}
        </div>
        <div className="flex h-36 items-end gap-2 rounded-xl border p-4">
          {BARS.map((h, i) => (
            <div key={i} className="flex-1 rounded-t-sm bg-muted-foreground/25" style={{ height: `${h}%` }} />
          ))}
        </div>
      </div>
      <div className="absolute inset-0 flex items-center justify-center">
        <p
          id="preview"
          className="rounded-full bg-primary px-4 py-2 text-sm font-medium text-primary-foreground shadow-lg"
        >
          Opens with your first real call
        </p>
      </div>
    </section>
  );
}

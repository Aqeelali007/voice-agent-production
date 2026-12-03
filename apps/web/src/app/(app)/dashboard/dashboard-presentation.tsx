import {
  ArrowRightIcon,
  BookOpenIcon,
  ChartColumnIcon,
  CheckIcon,
  ChevronRightIcon,
  Clock3Icon,
  MessagesSquareIcon,
  PhoneCallIcon,
  PlugIcon,
  PlusIcon,
  SparklesIcon,
  type LucideIcon,
  UsersRoundIcon,
} from "lucide-react";
import Link from "next/link";

import { ButtonLink } from "@/components/button-link";
import { formatDateTime, formatSeconds } from "@/lib/format";
import type { HomeStep } from "@/lib/home-setup";
import { cn } from "@/lib/utils";

const SHORTCUTS: {
  href: string;
  title: string;
  text: string;
  icon: LucideIcon;
}[] = [
  {
    href: "/agents/new",
    title: "Hire an employee",
    text: "Start from a template or your own words.",
    icon: PlusIcon,
  },
  {
    href: "/agents",
    title: "All employees",
    text: "Set up, test and put them online.",
    icon: UsersRoundIcon,
  },
  {
    href: "/calls",
    title: "Conversations",
    text: "Every call with its transcript and summary.",
    icon: MessagesSquareIcon,
  },
  {
    href: "/analytics",
    title: "Performance",
    text: "How calls are going over time.",
    icon: ChartColumnIcon,
  },
  {
    href: "/knowledge",
    title: "Knowledge",
    text: "Documents and facts your employees answer from.",
    icon: BookOpenIcon,
  },
  {
    href: "/integrations",
    title: "Integrations",
    text: "Connect the tools your employees use on calls.",
    icon: PlugIcon,
  },
];

/** Panels on the home page: one raised surface, one hairline, one shadow. */
const PANEL =
  "min-w-0 w-full overflow-hidden rounded-xl border bg-card shadow-elevated";
const LINK =
  "rounded-sm text-sm text-muted-foreground underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-3 focus-visible:ring-ring/50";

type ActivityEntry = {
  id: string;
  action: string;
  at: Date;
  actor: string | null;
  agent: string | null;
  agentId: string | null;
  agentStatus: string | null;
};

type DashboardPresentationProps = {
  agentCount: number;
  activity: ActivityEntry[];
  callEvidence: "confirmed-phone" | "confirmed-none" | "uncertain";
  counts: { total: number; online: number; offline: number; setup: number };
  hero: { title: string; text: string; cta: string; href: string };
  month: {
    calls: number;
    totalSeconds: number;
    successful: number;
    failed: number;
  };
  next: HomeStep | undefined;
  steps: HomeStep[];
  verbs: Record<string, string>;
};

export function DashboardPresentation({
  agentCount,
  activity,
  callEvidence,
  counts,
  hero,
  month,
  next,
  steps,
  verbs,
}: DashboardPresentationProps) {
  const completed = steps.filter((step) => step.done).length;

  return (
    <div className="flex min-w-0 w-full flex-col gap-6 pb-16">
      <SetupProgress
        agentCount={agentCount}
        completed={completed}
        hero={hero}
        monthCalls={month.calls}
        next={next}
        steps={steps}
      />

      <EmployeeStatus counts={counts} />

      <div className="grid min-w-0 w-full grid-cols-1 items-start gap-6 lg:grid-cols-2">
        {callEvidence === "confirmed-phone" ? (
          <CallMetrics month={month} />
        ) : callEvidence === "uncertain" ? (
          <UncertainCallHistory />
        ) : (
          <FirstCallActivation />
        )}
        <QuickActions />
      </div>

      <RecentActivity activity={activity} verbs={verbs} />
    </div>
  );
}

function SetupProgress({
  agentCount,
  completed,
  hero,
  monthCalls,
  next,
  steps,
}: Pick<
  DashboardPresentationProps,
  "agentCount" | "hero" | "next" | "steps"
> & { completed: number; monthCalls: number }) {
  const percent = steps.length
    ? Math.round((completed / steps.length) * 100)
    : 0;
  return (
    <section
      aria-labelledby="hero"
      className="min-w-0 w-full overflow-hidden rounded-xl border border-gradient shadow-elevated"
    >
      <div className="grid min-w-0 grid-cols-1 gap-5 p-5 sm:p-6 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center">
        <div className="min-w-0">
          <p className="mb-2 flex items-center gap-1.5 text-xs font-medium text-highlight-foreground">
            <SparklesIcon className="size-3.5" aria-hidden />
            Next best action
          </p>
          <h2 id="hero" className="text-2xl text-balance sm:text-3xl">
            {hero.title}
          </h2>
          <p className="mt-1.5 max-w-2xl text-sm leading-6 text-muted-foreground text-pretty">
            {hero.text}
          </p>
        </div>
        <ButtonLink href={hero.href} size="lg" className="w-full px-4 sm:w-fit">
          {hero.cta}
          <ArrowRightIcon data-icon="inline-end" aria-hidden />
        </ButtonLink>
      </div>

      <div className="border-t bg-card/60 px-5 py-4 sm:px-6">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs font-medium text-muted-foreground">
            {completed} of {steps.length} setup steps complete
          </p>
          <p className="text-xs text-muted-foreground">
            {agentCount} employee{agentCount === 1 ? "" : "s"} · {monthCalls}{" "}
            call{monthCalls === 1 ? "" : "s"} in 30 days, test calls included
          </p>
        </div>
        {/* The sentence above carries the number; the bar only shows it. */}
        <div
          aria-hidden
          className="mb-3 h-1 overflow-hidden rounded-full bg-muted"
        >
          <div
            className="h-full rounded-full bg-gradient-brand transition-[width] motion-reduce:transition-none"
            style={{ width: `${percent}%` }}
          />
        </div>
        <ol
          aria-label="Setup"
          className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4"
        >
          {steps.map((step, index) => (
            <li key={step.id}>
              <Link
                href={step.href}
                aria-current={step === next ? "step" : undefined}
                className={cn(
                  "flex min-h-9 items-center gap-2 rounded-md border bg-card px-3 text-sm outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50",
                  step.done &&
                    "border-success/25 bg-success-soft text-success hover:bg-success-soft",
                  step === next &&
                    "border-primary/50 bg-primary/5 font-medium hover:bg-primary/10",
                )}
              >
                {step.done ? (
                  <CheckIcon aria-hidden className="size-3.5 shrink-0" />
                ) : (
                  <span
                    aria-hidden
                    className={cn(
                      "grid size-5 shrink-0 place-items-center rounded-full border text-[0.625rem]",
                      step === next &&
                        "border-transparent bg-gradient-brand text-primary-foreground",
                    )}
                  >
                    {index + 1}
                  </span>
                )}
                <span className="min-w-0 truncate">{step.label}</span>
                <span className="sr-only">
                  {step.done ? ", done" : ", to do"}
                </span>
              </Link>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

/** The workspace's employees by state: compact tiles plus one bar showing the split. */
function EmployeeStatus({
  counts,
}: Pick<DashboardPresentationProps, "counts">) {
  const parts = [
    { label: "Online", value: counts.online, dot: "bg-success" },
    { label: "Offline", value: counts.offline, dot: "bg-muted-foreground/60" },
    { label: "In setup", value: counts.setup, dot: "bg-warning" },
  ];
  const sum = counts.online + counts.offline + counts.setup;

  return (
    <section aria-labelledby="employee-status" className={PANEL}>
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-4 sm:px-5">
        <h2 id="employee-status" className="font-semibold">
          Employee status
        </h2>
        <Link href="/agents" className={LINK}>
          Manage employees
        </Link>
      </div>
      {sum > 0 && (
        <div
          aria-hidden
          className="mx-4 mt-3 flex h-1.5 gap-0.5 overflow-hidden rounded-full sm:mx-5"
        >
          {parts.map(
            ({ label, value, dot }) =>
              value > 0 && (
                <span
                  key={label}
                  className={cn("h-full rounded-full", dot)}
                  style={{ width: `${(value / sum) * 100}%` }}
                />
              ),
          )}
        </div>
      )}
      <dl className="grid min-w-0 grid-cols-2 gap-px sm:grid-cols-4">
        {[{ label: "Total", value: counts.total, dot: "" }, ...parts].map(
          ({ label, value, dot }) => (
            <div key={label} className="min-w-0 px-4 py-3 sm:px-5">
              <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
                {dot && (
                  <span
                    aria-hidden
                    className={cn("size-1.5 rounded-full", dot)}
                  />
                )}
                {label}
              </dt>
              <dd className="mt-0.5 text-xl font-semibold tracking-tight tabular-nums">
                {value}
              </dd>
            </div>
          ),
        )}
      </dl>
    </section>
  );
}

function CallMetrics({ month }: Pick<DashboardPresentationProps, "month">) {
  const metrics = [
    { label: "Calls", value: month.calls },
    { label: "Talk time", value: formatSeconds(month.totalSeconds) },
    { label: "Successful", value: month.successful },
    { label: "Failed", value: month.failed },
  ];

  return (
    <section aria-labelledby="calls" className={PANEL}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3 sm:px-5">
        <div>
          <h2 id="calls" className="font-semibold">
            Calls in the last 30 days
          </h2>
          <p className="text-xs text-muted-foreground">
            Live workspace totals, test calls included
          </p>
        </div>
        <Link href="/analytics" className={LINK}>
          Performance
        </Link>
      </div>
      <dl className="grid min-w-0 w-full grid-cols-2">
        {metrics.map(({ label, value }, index) => (
          <div
            key={label}
            className={cn(
              "min-w-0 px-4 py-4 sm:px-5",
              index < 2 && "border-b",
              index % 2 === 0 && "border-r",
            )}
          >
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="mt-1 truncate text-2xl font-semibold tracking-tight tabular-nums">
              {value}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function UncertainCallHistory() {
  return (
    <section aria-labelledby="uncertain-call-history" className={PANEL}>
      <div className="flex gap-3 border-b px-4 py-4 sm:px-5">
        <IconTile icon={MessagesSquareIcon} />
        <div className="min-w-0">
          <h2 id="uncertain-call-history" className="font-semibold">
            Call history needs review
          </h2>
          <p className="mt-1 text-sm leading-6 text-muted-foreground">
            Only the newest 100 conversations were reviewed, so older phone
            calls may exist outside this sample.
          </p>
        </div>
      </div>
      <div className="px-4 py-4 sm:px-5">
        <p className="text-sm text-muted-foreground">
          Open Conversations to review the complete history and filters. No call
          activation milestone is inferred from the truncated sample.
        </p>
        <ButtonLink href="/calls" size="sm" className="mt-4">
          Review conversations
        </ButtonLink>
      </div>
    </section>
  );
}

function FirstCallActivation() {
  return (
    <section aria-labelledby="first-call" className={PANEL}>
      <div className="flex gap-3 border-b px-4 py-4 sm:px-5">
        <IconTile icon={PhoneCallIcon} />
        <div className="min-w-0">
          <h2 id="first-call" className="font-semibold">
            Your first real call starts the report
          </h2>
          <p className="mt-1 text-sm leading-6 text-muted-foreground">
            Complete setup and answer a phone call. That is when verified
            performance data appears here.
          </p>
        </div>
      </div>
      <div className="px-4 py-4 sm:px-5">
        <p className="flex items-start gap-2 text-sm text-muted-foreground">
          <CheckIcon
            className="mt-0.5 size-4 shrink-0 text-success"
            aria-hidden
          />
          Nothing is estimated or generated. Test calls stay disclosed and
          separate from this activation milestone.
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          <ButtonLink href="/agents" size="sm">
            Review employees
          </ButtonLink>
          <ButtonLink href="/calls" variant="outline" size="sm">
            Open conversations
          </ButtonLink>
        </div>
      </div>
    </section>
  );
}

/** A small icon on a tinted tile, the home page's one icon treatment. */
function IconTile({
  icon: Icon,
  size = "md",
}: {
  icon: LucideIcon;
  size?: "sm" | "md";
}) {
  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary",
        size === "md" ? "size-10" : "size-8",
      )}
    >
      <Icon className="size-4" aria-hidden />
    </span>
  );
}

function QuickActions() {
  return (
    <section
      aria-labelledby="shortcuts"
      className="flex min-w-0 w-full flex-col gap-2"
    >
      <div className="flex items-baseline justify-between gap-3 px-1">
        <h2 id="shortcuts" className="font-semibold">
          Quick actions
        </h2>
        <p className="text-xs text-muted-foreground">Jump to your workspace</p>
      </div>
      <ul className={cn(PANEL, "divide-y")}>
        {SHORTCUTS.map(({ href, title, text, icon }) => (
          <li key={href}>
            <Link
              href={href}
              className="group flex min-w-0 min-h-13 items-center gap-3 px-4 py-2.5 outline-none transition-colors hover:bg-muted/60 focus-visible:bg-muted focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/50"
            >
              <IconTile icon={icon} size="sm" />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium">{title}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {text}
                </span>
              </span>
              <ChevronRightIcon
                aria-hidden
                className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:text-foreground motion-safe:group-hover:translate-x-0.5"
              />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

function RecentActivity({
  activity,
  verbs,
}: Pick<DashboardPresentationProps, "activity" | "verbs">) {
  return (
    <section
      aria-labelledby="activity"
      className="flex min-w-0 w-full flex-col gap-2"
    >
      <div className="flex items-baseline justify-between gap-3 px-1">
        <h2 id="activity" className="font-semibold">
          Recent activity
        </h2>
        <p className="text-xs text-muted-foreground">
          Latest workspace changes
        </p>
      </div>
      {activity.length === 0 ? (
        <p className="rounded-xl border border-dashed bg-card p-6 text-center text-sm text-muted-foreground">
          Nothing yet. Hire an employee to get started.
        </p>
      ) : (
        <ol className={cn(PANEL, "divide-y")}>
          {activity.map((entry) => (
            <li key={entry.id} className="flex gap-3 px-4 py-3.5 sm:px-5">
              <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-primary/10">
                <Clock3Icon className="size-3.5 text-primary" aria-hidden />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm leading-6">
                  <span className="font-medium">
                    {entry.actor ?? "Someone"}
                  </span>{" "}
                  <span className="text-muted-foreground">
                    {verbs[entry.action] ?? entry.action}
                  </span>
                  {entry.agent && (
                    <>
                      {" "}
                      {entry.agentStatus === "ARCHIVED" ? (
                        <span className="font-medium">{entry.agent}</span>
                      ) : (
                        <Link
                          href={`/agents/${entry.agentId}`}
                          className="rounded-sm font-medium underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
                        >
                          {entry.agent}
                        </Link>
                      )}
                    </>
                  )}
                </p>
                <time
                  dateTime={entry.at.toISOString()}
                  className="text-xs text-muted-foreground"
                >
                  {formatDateTime(entry.at)}
                </time>
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

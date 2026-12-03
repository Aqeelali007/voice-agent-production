import { CheckIcon, CircleAlertIcon, PencilRulerIcon } from "lucide-react";
import Link from "next/link";

import { ButtonLink } from "@/components/button-link";
import { StatusBadge } from "@/components/status-badge";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { AgentStatus } from "@/server/agents/lifecycle";

// The configuration areas and the existing tab that holds each. The AI model isn't configurable per agent, so it isn't listed.
const configuration = (base: string) => [
  {
    title: "Identity",
    text: "Name, role and employee ID.",
    tab: "Settings",
    href: `${base}/settings`,
  },
  {
    title: "Voice and speech",
    text: "Voice, speaking style and pronunciations.",
    tab: "Voice",
    href: `${base}/voice`,
  },
  {
    title: "Languages",
    text: "The main language and the others callers may use.",
    tab: "Voice",
    href: `${base}/voice`,
  },
  {
    title: "Instructions and flow",
    text: "The call script: each step and what the agent does there.",
    tab: "Call script",
    href: `${base}/flow`,
  },
  {
    title: "Call behavior",
    text: "Call length limits and handoff to a person.",
    tab: "Settings",
    href: `${base}/settings`,
  },
  {
    title: "Knowledge",
    text: "Documents it answers from, and gaps from real calls.",
    tab: "Training",
    href: `${base}/training`,
  },
  {
    title: "Integrations",
    text: "Actions and the systems it connects to.",
    tab: "Actions",
    href: `${base}/tools`,
  },
  {
    title: "Outcomes",
    text: "How calls end and what gets recorded.",
    tab: "Outcomes",
    href: `${base}/outcomes`,
  },
  {
    title: "Deployment",
    text: "Phone number, answering hours and going live.",
    tab: "Answer calls",
    href: `${base}/calls`,
  },
];

/** One row of the "Get online" checklist. Optional rows are never counted; rows without a link say what to do. */
export type ReadinessStep = {
  label: string;
  done: boolean;
  detail?: string;
  optional?: boolean;
  href?: string;
  action?: string;
};

export type AgentOverviewPresentationProps = {
  agent: {
    id: string;
    name: string;
    status: AgentStatus;
    statusReason: string | null;
    createdAt: Date;
  };
  role: string;
  voice: string | null;
  languages: string[];
  inUseVersion: number | null;
  isLive: boolean;
  blockedReason: string | undefined;
  purpose: string | null;
  objectives: string[];
  followsPrompt?: boolean; // on calls, instead of its purpose and objectives
  workflowSteps: number;
  workflowProblems: number;
  actionCount: number;
  readiness: ReadinessStep[];
  statusControls: React.ReactNode;
  healthControl: React.ReactNode;
};

export function AgentOverviewPresentation({
  agent,
  role,
  voice,
  languages,
  inUseVersion,
  isLive,
  blockedReason,
  purpose,
  objectives,
  followsPrompt = false,
  workflowSteps,
  workflowProblems,
  actionCount,
  readiness,
  statusControls,
  healthControl,
}: AgentOverviewPresentationProps) {
  const base = `/agents/${agent.id}`;
  const required = readiness.filter((step) => !step.optional);
  const readyCount = required.filter((step) => step.done).length;
  const allSet = isLive && readyCount === required.length;

  return (
    <div className="mx-auto flex min-w-0 w-full max-w-6xl flex-col gap-5 pb-16">
      <section
        aria-labelledby="operational-status"
        className="min-w-0 overflow-hidden rounded-xl border bg-card shadow-xs"
      >
        <div className="flex flex-wrap items-center gap-3 border-b px-4 py-3 sm:px-5">
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
              Operations
            </p>
            <div className="mt-1 flex min-w-0 flex-wrap items-center gap-2">
              <h2 id="operational-status" className="text-base font-semibold">
                Operational status
              </h2>
              <StatusBadge status={agent.status} />
            </div>
          </div>
          <p className="text-sm text-muted-foreground">
            {readyCount} of {required.length} ready
          </p>
        </div>

        <div className="grid min-w-0 grid-cols-1 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
          <div className="flex min-w-0 flex-col gap-4 p-4 sm:p-5 lg:border-r">
            <div>
              <p className="text-xs font-medium text-muted-foreground">
                Deployment
              </p>
              <p className="mt-1 text-sm leading-6">
                {inUseVersion
                  ? `Version ${inUseVersion} is in use${
                      isLive ? " and takes calls." : "."
                    }`
                  : "No approved version is deployed."}
              </p>
              <p className="mt-1 text-sm text-muted-foreground">
                Employees take calls only after a version is approved and
                they&apos;re switched on.
              </p>
            </div>

            {agent.statusReason && (
              <p
                role="status"
                className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive-soft px-3 py-2 text-sm text-destructive"
              >
                <CircleAlertIcon
                  aria-hidden
                  className="mt-0.5 size-4 shrink-0"
                />
                <span className="min-w-0">{agent.statusReason}</span>
              </p>
            )}

            <div className="flex min-w-0 flex-wrap items-center gap-3">
              {healthControl}
              {statusControls}
              {blockedReason && (
                <p
                  id="go-online-blocked"
                  className="min-w-0 text-sm text-muted-foreground"
                >
                  {blockedReason}
                </p>
              )}
            </div>
          </div>

          <div className="min-w-0 border-t p-4 sm:p-5 lg:border-t-0">
            <div className="mb-3 flex items-center justify-between gap-3">
              <h3 id="get-online" className="text-sm font-semibold">
                Get online
              </h3>
              <span className="text-xs text-muted-foreground">
                {readyCount}/{required.length}
              </span>
            </div>
            {allSet ? (
              <p className="flex items-start gap-2 rounded-lg border bg-background/60 p-3 text-sm">
                <CheckIcon
                  aria-hidden
                  className="mt-0.5 size-4 shrink-0 text-success"
                />
                <span className="min-w-0">
                  All set: it&apos;s online and taking calls.
                </span>
              </p>
            ) : (
              <ol aria-labelledby="get-online" className="grid min-w-0 gap-2">
                {readiness.map((step) => (
                  <li
                    key={step.label}
                    className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 rounded-lg border bg-background/60 p-3"
                  >
                    <span
                      aria-hidden
                      className={cn(
                        "grid size-6 place-items-center rounded-full border",
                        step.done &&
                          "border-transparent bg-success-soft text-success",
                        step.optional && "border-dashed",
                      )}
                    >
                      {step.done && <CheckIcon className="size-3.5" />}
                    </span>
                    <span className="min-w-0 text-sm">
                      {step.label}
                      <span className="sr-only">
                        {step.done
                          ? ", done"
                          : step.optional
                            ? ", optional"
                            : ", to do"}
                      </span>
                      {!step.done && step.detail && (
                        <span className="mt-0.5 block text-xs leading-relaxed wrap-break-word text-muted-foreground">
                          {step.detail}
                        </span>
                      )}
                    </span>
                    {step.href && (
                      <ButtonLink
                        href={step.href}
                        variant={step.done ? "ghost" : "outline"}
                        size="sm"
                        aria-label={`${step.action}: ${step.label}`}
                      >
                        {step.action}
                      </ButtonLink>
                    )}
                  </li>
                ))}
              </ol>
            )}
          </div>
        </div>
      </section>

      <section
        aria-labelledby="employee-profile"
        className="min-w-0 overflow-hidden rounded-xl border bg-card shadow-xs"
      >
        <div className="flex flex-wrap items-center gap-3 border-b px-4 py-3 sm:px-5">
          <h2 id="employee-profile">Employee profile</h2>
        </div>
        <div className="grid min-w-0 grid-cols-1 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
          <div className="min-w-0 p-4 sm:p-5 lg:border-r">
            <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
              Identity
            </h3>
            <dl className="mt-4 grid min-w-0 grid-cols-[max-content_minmax(0,1fr)] gap-x-5 gap-y-3 text-sm">
              <dt className="text-muted-foreground">Role</dt>
              <dd className="min-w-0 break-words">{role}</dd>
              <dt className="text-muted-foreground">Languages</dt>
              <dd className="min-w-0 break-words">
                {languages.join(", ") || "Not set yet"}
              </dd>
              <dt className="text-muted-foreground">Voice</dt>
              <dd className="min-w-0 break-words">
                {voice ?? "Not chosen yet"}
              </dd>
              <dt className="text-muted-foreground">Version in use</dt>
              <dd>{inUseVersion ? `Version ${inUseVersion}` : "None yet"}</dd>
              <dt className="text-muted-foreground">Created</dt>
              <dd>{formatDate(agent.createdAt)}</dd>
              <dt className="text-muted-foreground">Employee ID</dt>
              <dd className="min-w-0 font-mono text-xs leading-5 break-all">
                {agent.id}
              </dd>
            </dl>
          </div>

          <div className="min-w-0 border-t p-4 sm:p-5 lg:border-t-0">
            <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
              Purpose and objectives
            </h3>
            {purpose ? (
              <div className="mt-4 flex flex-col gap-4">
                {followsPrompt && (
                  <p className="text-sm text-muted-foreground">
                    This is a summary. On calls it follows its prompt, which is
                    in Training.
                  </p>
                )}
                <p className="max-w-2xl text-sm leading-6 text-pretty">
                  {purpose}
                </p>
                {objectives.length > 0 && (
                  <ul className="grid min-w-0 gap-2 text-sm">
                    {objectives.map((objective, index) => (
                      <li
                        key={`${index}-${objective}`}
                        className="flex items-start gap-2"
                      >
                        <CheckIcon
                          aria-hidden
                          className="mt-0.5 size-4 shrink-0 text-success"
                        />
                        <span className="min-w-0">{objective}</span>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="border-t pt-3 text-sm text-muted-foreground">
                  {workflowSteps} steps in its call script
                  {workflowProblems > 0 && (
                    <span className="text-destructive">
                      {" "}
                      · {workflowProblems} to fix
                    </span>
                  )}
                  {" · "}
                  {actionCount} action{actionCount === 1 ? "" : "s"}
                </p>
              </div>
            ) : (
              <div className="mt-2">
                <Empty>
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <PencilRulerIcon />
                    </EmptyMedia>
                    <EmptyTitle>Not designed yet</EmptyTitle>
                    <EmptyDescription>
                      The call script, voice and languages are designed from
                      your description when the agent is created.
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              </div>
            )}
          </div>
        </div>
      </section>

      <nav
        aria-labelledby="employee-configuration"
        className="min-w-0 overflow-hidden rounded-xl border bg-card shadow-xs"
      >
        <div className="border-b px-4 py-3 sm:px-5">
          <h2 id="employee-configuration">Configuration</h2>
          <p className="text-xs text-muted-foreground">
            Where each part of this employee is set up.
          </p>
        </div>
        {/* Each cell draws its right and bottom hairline; the negative margin clips them at the card's edge. */}
        <ul className="-mr-px -mb-px grid min-w-0 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3">
          {configuration(base).map((area) => (
            <li key={area.title} className="min-w-0 border-b sm:border-r">
              <Link
                href={area.href}
                className="group flex h-full min-h-11 min-w-0 items-start gap-3 p-4 outline-none transition-colors hover:bg-muted/40 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset motion-reduce:transition-none sm:px-5"
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">
                    {area.title}
                  </span>
                  <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
                    {area.text}
                  </span>
                </span>
                <span className="shrink-0 text-xs text-muted-foreground group-hover:text-foreground">
                  {area.tab}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}

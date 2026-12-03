import { BotIcon, CopyIcon } from "lucide-react";
import Link from "next/link";

import { duplicateAgentAction } from "@/app/(app)/agents/actions";
import { ButtonLink } from "@/components/button-link";
import { CreateAgentLink } from "@/components/create-agent-link";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { agentTypeLabel, formatDate } from "@/lib/format";
import type { AgentSummary } from "@/server/agents/agents";
import { STATUS_INFO } from "@/server/agents/lifecycle";

import { DirectoryFilter } from "./directory-filter";

const DIRECTORY_GRID =
  "lg:grid-cols-[minmax(0,2fr)_minmax(6rem,.7fr)_minmax(7rem,1fr)_minmax(8rem,.9fr)_minmax(6rem,.7fr)_auto]";

export function AgentDirectoryPresentation({
  agents,
}: {
  agents: AgentSummary[];
}) {
  if (agents.length === 0) {
    return (
      <div className="min-w-0 pb-24">
        <Empty className="border bg-card">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <BotIcon />
            </EmptyMedia>
            <EmptyTitle>No AI employees yet</EmptyTitle>
            <EmptyDescription>
              Create one, describe what it should do, and the builder designs
              its call flow.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <CreateAgentLink variant="outline" />
          </EmptyContent>
        </Empty>
      </div>
    );
  }

  return (
    <section
      aria-labelledby="agent-directory-heading"
      className="min-w-0 pb-24"
    >
      <h2 id="agent-directory-heading" className="sr-only">
        AI employee directory
      </h2>
      <DirectoryFilter
        header={<DirectoryHeader />}
        items={agents.map((agent) => ({
          id: agent.id,
          group: STATUS_INFO[agent.status].group,
          text: [
            agent.name,
            agentTypeLabel(agent.type),
            agent.description,
            agent.voice,
            ...agent.languages,
          ]
            .filter(Boolean)
            .join(" ")
            .toLowerCase(),
          row: <DirectoryRow agent={agent} />,
        }))}
      />
    </section>
  );
}

function DirectoryHeader() {
  return (
    <div
      aria-hidden
      className={`hidden items-center gap-4 border-b bg-muted/40 px-5 py-2 text-xs font-medium text-muted-foreground lg:grid ${DIRECTORY_GRID}`}
    >
      <span>Employee</span>
      <span>Status</span>
      <span>Voice &amp; languages</span>
      <span>Calls</span>
      <span>Created</span>
      <span className="text-right">Actions</span>
    </div>
  );
}

function DirectoryRow({ agent }: { agent: AgentSummary }) {
  const detailHref = `/agents/${agent.id}`;

  return (
    <article
      className={`grid min-w-0 gap-4 p-4 transition-colors hover:bg-muted/30 motion-reduce:transition-none lg:items-center lg:gap-4 lg:px-5 lg:py-4 ${DIRECTORY_GRID}`}
    >
      <div className="flex min-w-0 items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-background text-muted-foreground">
          <BotIcon className="size-4" aria-hidden />
        </span>
        <div className="min-w-0">
          <h3 className="truncate font-semibold">
            <Link
              href={detailHref}
              className="rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              {agent.name}
            </Link>
          </h3>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {agentTypeLabel(agent.type)}
          </p>
          <p className="mt-2 line-clamp-2 text-sm leading-relaxed text-muted-foreground">
            {agent.description ?? "Not designed yet."}
          </p>
        </div>
      </div>

      <dl className="grid min-w-0 grid-cols-1 gap-3 min-[360px]:grid-cols-2 lg:contents">
        <Detail term="Status">
          <StatusBadge status={agent.status} />
          {agent.statusReason && (
            <p className="mt-1 line-clamp-2 text-xs leading-snug text-muted-foreground">
              {agent.statusReason}
            </p>
          )}
        </Detail>
        <Detail term="Voice & languages">
          <p className="truncate font-medium">{agent.voice ?? "Not chosen"}</p>
          <p className="mt-0.5 text-xs leading-snug text-muted-foreground">
            {agent.languages.join(", ") || "Not chosen"}
          </p>
        </Detail>
        <Detail term="Calls">
          <p className="font-medium tabular-nums">
            {agent.lastCallAt
              ? `${agent.calls} · last ${formatDate(agent.lastCallAt)}`
              : "None yet"}
          </p>
        </Detail>
        <Detail term="Created">
          <p className="font-medium tabular-nums">
            {formatDate(agent.createdAt)}
          </p>
        </Detail>
      </dl>

      <div className="flex min-w-0 items-center gap-2 lg:justify-end">
        <ButtonLink
          href={detailHref}
          variant="outline"
          size="sm"
          className="min-h-11 flex-1 lg:min-h-8 lg:flex-none"
        >
          Open
        </ButtonLink>
        <form action={duplicateAgentAction.bind(null, agent.id)}>
          <Button
            type="submit"
            variant="ghost"
            size="sm"
            className="min-h-11 lg:min-h-8"
            aria-label={`Duplicate ${agent.name}`}
          >
            <CopyIcon aria-hidden />
            <span>Duplicate</span>
          </Button>
        </form>
      </div>
    </article>
  );
}

function Detail({
  term,
  children,
}: {
  term: string;
  children: React.ReactNode;
}) {
  return (
    <div className="min-w-0">
      <dt className="mb-1 text-xs font-medium text-muted-foreground lg:sr-only">
        {term}
      </dt>
      <dd className="min-w-0 text-sm">{children}</dd>
    </div>
  );
}

export function AgentDirectorySkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading AI employees"
      aria-busy
      className="min-w-0 pb-24"
    >
      <div className="overflow-hidden rounded-xl border bg-card">
        <div className="hidden h-9 border-b bg-muted/40 lg:block" />
        <div className="divide-y">
          {[0, 1, 2, 3].map((index) => (
            <div
              key={index}
              className={`grid gap-4 p-4 lg:items-center lg:px-5 ${DIRECTORY_GRID}`}
            >
              <div className="flex items-start gap-3">
                <Skeleton className="size-9 rounded-lg" />
                <div className="grid flex-1 gap-2">
                  <Skeleton className="h-4 w-2/5" />
                  <Skeleton className="h-3 w-1/4" />
                  <Skeleton className="h-3 w-4/5" />
                </div>
              </div>
              <Skeleton className="h-6 w-20 rounded-full" />
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-4 w-20" />
              <Skeleton className="h-11 w-full lg:h-8 lg:w-32" />
            </div>
          ))}
        </div>
      </div>
      <span className="sr-only">Loading AI employees</span>
    </div>
  );
}

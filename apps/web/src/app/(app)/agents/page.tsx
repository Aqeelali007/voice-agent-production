import { BotIcon, CopyIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { duplicateAgentAction } from "@/app/(app)/agents/actions";
import { ButtonLink } from "@/components/button-link";
import { CreateAgentLink } from "@/components/create-agent-link";
import { PageBody, PageHeader } from "@/components/page";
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
import { type AgentSummary, listAgents } from "@/server/agents/agents";
import { requireOrg } from "@/server/tenancy";

export const metadata: Metadata = { title: "My voice agents" };

export default function AgentsPage() {
  return (
    <>
      <PageHeader title="My voice agents">
        <CreateAgentLink />
      </PageHeader>
      <PageBody>
        <Suspense fallback={<AgentGridSkeleton />}>
          <AgentGrid />
        </Suspense>
      </PageBody>
    </>
  );
}

async function AgentGrid() {
  const agents = await listAgents(await requireOrg());
  if (agents.length === 0) {
    return (
      <Empty className="border">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <BotIcon />
          </EmptyMedia>
          <EmptyTitle>No voice agents yet</EmptyTitle>
          <EmptyDescription>
            Create one, describe what it should do, and the builder designs its
            call flow.
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <CreateAgentLink variant="outline" />
        </EmptyContent>
      </Empty>
    );
  }
  return (
    <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
      {agents.map((agent) => (
        <AgentCard key={agent.id} agent={agent} />
      ))}
    </ul>
  );
}

function AgentCard({ agent }: { agent: AgentSummary }) {
  return (
    <li className="flex flex-col gap-4 rounded-xl border bg-card p-4">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-semibold">
            <Link
              href={`/agents/${agent.id}`}
              className="rounded-sm hover:underline"
            >
              {agent.name}
            </Link>
          </h2>
          <p className="text-xs text-muted-foreground">
            {agentTypeLabel(agent.type)}
          </p>
        </div>
        <StatusBadge status={agent.status} />
      </div>
      <p className="line-clamp-2 text-muted-foreground">
        {agent.description ?? "Not designed yet."}
      </p>
      <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-xs">
        <dt className="text-muted-foreground">Voice</dt>
        <dd className="truncate">{agent.voice ?? "Not chosen"}</dd>
        <dt className="text-muted-foreground">Languages</dt>
        <dd>{agent.languages.join(", ") || "Not chosen"}</dd>
        <dt className="text-muted-foreground">Calls</dt>
        <dd>
          {agent.lastCallAt
            ? `${agent.calls} · last ${formatDate(agent.lastCallAt)}`
            : "None yet"}
        </dd>
        <dt className="text-muted-foreground">Created</dt>
        <dd>{formatDate(agent.createdAt)}</dd>
      </dl>
      <div className="mt-auto flex gap-2">
        <ButtonLink href={`/agents/${agent.id}`} variant="outline" size="sm">
          Open
        </ButtonLink>
        <form action={duplicateAgentAction.bind(null, agent.id)}>
          <Button
            type="submit"
            variant="ghost"
            size="sm"
            aria-label={`Duplicate ${agent.name}`}
          >
            <CopyIcon aria-hidden />
            Duplicate
          </Button>
        </form>
      </div>
    </li>
  );
}

function AgentGridSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading agents"
      className="grid gap-4 md:grid-cols-2 xl:grid-cols-3"
    >
      {[0, 1, 2].map((i) => (
        <Skeleton key={i} className="h-52 rounded-xl" />
      ))}
    </div>
  );
}

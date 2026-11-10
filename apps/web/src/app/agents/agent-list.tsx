import { BotIcon, ChevronRightIcon } from "lucide-react";
import Link from "next/link";

import { AGENT_TYPES, LANGUAGES } from "@/app/agents/options";
import { ButtonLink } from "@/components/button-link";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { listAgents } from "@/server/agents";

const EDITED = new Intl.DateTimeFormat("en-IN", {
  dateStyle: "medium",
  timeStyle: "short",
});

export async function AgentList() {
  const agents = await listAgents();
  if (agents.length === 0) return <NoAgents />;

  return (
    <ul className="divide-y overflow-hidden rounded-xl border bg-card">
      {agents.map(({ id, config, updatedAt }) => (
        <li key={id}>
          <Link
            href={`/agents/${id}`}
            className="flex items-center gap-3 px-4 py-3 outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset"
          >
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">{config.name}</p>
              <p className="truncate text-muted-foreground">
                {LANGUAGES[config.language]} · {AGENT_TYPES[config.agent_type]}{" "}
                · {config.voice.voice_id}
              </p>
            </div>
            <time
              dateTime={updatedAt.toISOString()}
              className="hidden shrink-0 text-muted-foreground sm:block"
            >
              Edited {EDITED.format(updatedAt)}
            </time>
            <ChevronRightIcon
              aria-hidden
              className="size-4 shrink-0 text-muted-foreground"
            />
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function AgentListSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading agents"
      className="divide-y rounded-xl border bg-card"
    >
      {[0, 1, 2].map((row) => (
        <div key={row} className="grid gap-2 px-4 py-3">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-4 w-64 max-w-full" />
        </div>
      ))}
    </div>
  );
}

function NoAgents() {
  return (
    <Empty className="border">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <BotIcon />
        </EmptyMedia>
        <EmptyTitle>No agents yet</EmptyTitle>
        <EmptyDescription>
          Create an agent, give it a voice and your business details, then talk
          to it right here.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <ButtonLink href="/agents/new">New agent</ButtonLink>
      </EmptyContent>
    </Empty>
  );
}

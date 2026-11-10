import { PlusIcon } from "lucide-react";
import type { Metadata } from "next";
import { Suspense } from "react";

import { AgentList, AgentListSkeleton } from "@/app/agents/agent-list";
import { ButtonLink } from "@/components/button-link";
import { PageBody, PageHeader } from "@/components/page";

export const metadata: Metadata = { title: "Agents" };

export default function AgentsPage() {
  return (
    <>
      <PageHeader title="Agents">
        <ButtonLink href="/agents/new">
          <PlusIcon aria-hidden />
          New agent
        </ButtonLink>
      </PageHeader>
      <PageBody>
        <Suspense fallback={<AgentListSkeleton />}>
          <AgentList />
        </Suspense>
      </PageBody>
    </>
  );
}

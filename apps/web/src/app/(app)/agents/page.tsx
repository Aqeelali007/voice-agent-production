import { UsersRoundIcon } from "lucide-react";
import type { Metadata } from "next";
import { Suspense } from "react";

import { CreateAgentLink } from "@/components/create-agent-link";
import { PageBody, PageHeader } from "@/components/page";
import { listAgents } from "@/server/agents/agents";
import { requireOrg } from "@/server/tenancy";

import {
  AgentDirectoryPresentation,
  AgentDirectorySkeleton,
} from "./agent-directory";

export const metadata: Metadata = { title: "AI employees" };

export default function AgentsPage() {
  return (
    <>
      <PageHeader
        title="AI employees"
        icon={UsersRoundIcon}
        description="Set up, monitor, and open each voice agent from one operational view."
      >
        <CreateAgentLink />
      </PageHeader>
      <PageBody>
        <Suspense fallback={<AgentDirectorySkeleton />}>
          <AgentDirectory />
        </Suspense>
      </PageBody>
    </>
  );
}

export async function AgentDirectory() {
  const agents = await listAgents(await requireOrg());
  return <AgentDirectoryPresentation agents={agents} />;
}

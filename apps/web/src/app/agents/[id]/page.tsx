import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { saveAgent } from "@/app/agents/actions";
import { AgentForm } from "@/app/agents/agent-form";
import { PageBody, PageHeader } from "@/components/page";
import { getAgent } from "@/server/agents";
import { listLibraryVoices } from "@/server/voice-library/library";

export async function generateMetadata({
  params,
}: PageProps<"/agents/[id]">): Promise<Metadata> {
  const agent = await getAgent((await params).id);
  return { title: agent?.config.name ?? "Agent not found" };
}

export default async function AgentPage({ params }: PageProps<"/agents/[id]">) {
  const { id } = await params;
  const [agent, voices] = await Promise.all([
    getAgent(id),
    listLibraryVoices(),
  ]);
  if (!agent) notFound();

  return (
    <>
      <PageHeader title={agent.config.name} />
      <PageBody>
        <AgentForm
          initial={agent.config}
          voices={voices}
          save={saveAgent.bind(null, agent.id)}
          submitLabel="Save"
        />
      </PageBody>
    </>
  );
}

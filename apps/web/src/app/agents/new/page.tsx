import type { Metadata } from "next";
import { Suspense } from "react";

import { saveAgent } from "@/app/agents/actions";
import { AgentForm } from "@/app/agents/agent-form";
import { AgentFormSkeleton } from "@/app/agents/agent-form-skeleton";
import { NEW_AGENT } from "@/app/agents/options";
import { PageBody, PageHeader } from "@/components/page";
import { listLibraryVoices } from "@/server/voice-library/library";

export const metadata: Metadata = { title: "New agent" };

export default function NewAgentPage() {
  return (
    <>
      <PageHeader title="New agent" />
      <PageBody>
        <Suspense fallback={<AgentFormSkeleton />}>
          <NewAgentForm />
        </Suspense>
      </PageBody>
    </>
  );
}

async function NewAgentForm() {
  return (
    <AgentForm
      initial={NEW_AGENT}
      voices={await listLibraryVoices()}
      save={saveAgent.bind(null, null)}
      submitLabel="Create agent"
    />
  );
}

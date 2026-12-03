import { AGENT_TYPES } from "@voice/agent-config";
import { ArrowLeftIcon, UserPlusIcon } from "lucide-react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";

import { NewAgent } from "@/app/(app)/agents/new/new-agent";
import { ButtonLink } from "@/components/button-link";
import { PageBody, PageHeader } from "@/components/page";
import { SetupProgress } from "@/components/setup-progress";
import { Skeleton } from "@/components/ui/skeleton";
import { AGENT_TEMPLATES } from "@/lib/agent-templates";
import { sessionIdFrom } from "@/lib/creation";
import { builderConfigured } from "@/server/builder/model";
import { type CreationState, loadCreation } from "@/server/creation/creation";
import { requireOrg } from "@/server/tenancy";

export const metadata: Metadata = { title: "Hire an employee" };

export default function NewAgentPage({
  searchParams,
}: PageProps<"/agents/new">) {
  return (
    <>
      <PageHeader
        title="Hire an employee"
        description="Describe the job, answer a few questions, then review the agent before you create it."
        icon={UserPlusIcon}
      >
        <ButtonLink href="/agents" variant="ghost" size="sm">
          <ArrowLeftIcon data-icon="inline-start" aria-hidden />
          All employees
        </ButtonLink>
      </PageHeader>
      <Suspense
        fallback={
          <>
            <SetupProgress current="describe" />
            <PageBody>
              <Skeleton
                role="status"
                aria-label="Loading your setup"
                className="mx-auto h-80 w-full max-w-4xl min-w-0 rounded-xl"
              />
            </PageBody>
          </>
        }
      >
        <Start searchParams={searchParams} />
      </Suspense>
    </>
  );
}

/** The session in the URL, if there is one. Otherwise a fresh form, which a link may fill in. */
export async function Start({
  searchParams,
}: Pick<PageProps<"/agents/new">, "searchParams">) {
  await connection(); // the builder's configuration is read per request, not at build time
  const scope = await requireOrg();
  const configured = builderConfigured();
  const params = await searchParams;
  const first = (name: string) => [params[name]].flat()[0]; // the first, if it's repeated
  const session = sessionIdFrom(first("session"));
  const loaded: CreationState = session
    ? await loadCreation(scope, session)
    : { stage: "not_found" };
  if (loaded.stage === "created") redirect(`/agents/${loaded.agentId}`);
  const template = AGENT_TEMPLATES.find((t) => t.id === first("template"));
  return (
    <>
      {!configured && (
        <p
          role="alert"
          className="mx-4 mt-4 min-w-0 wrap-break-word rounded-xl border border-destructive/30 bg-destructive-soft p-4 text-destructive md:mx-6"
        >
          The agent builder isn&apos;t set up yet: add SARVAM_API_KEY (or
          ANTHROPIC_API_KEY) to the repo&apos;s .env file and{" "}
          <span className="font-medium">restart the dashboard.</span>
        </p>
      )}
      <NewAgent
        session={session}
        loaded={loaded}
        start={{
          type:
            AGENT_TYPES.find((t) => t === first("type")) ??
            template?.type ??
            null,
          description: template?.prompt ?? "",
          language: null,
        }}
        configured={configured}
      />
    </>
  );
}

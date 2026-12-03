import { HouseIcon } from "lucide-react";
import type { Metadata } from "next";
import { Suspense } from "react";

import { PageBody, PageHeader } from "@/components/page";
import { homeSteps } from "@/lib/home-setup";
import { listAgents, overview } from "@/server/agents/agents";
import { STATUS_INFO } from "@/server/agents/lifecycle";
import { callAnalytics } from "@/server/calls/analytics";
import { CALL_LIST_LIMIT, listCalls } from "@/server/calls/calls";
import { requireOrg } from "@/server/tenancy";

import { DashboardPresentation } from "./dashboard-presentation";
import { HomeSkeleton } from "./home-skeleton";

export const metadata: Metadata = { title: "Home" };

const VERBS: Record<string, string> = {
  "agent.created": "created",
  "agent.duplicated": "created a copy:",
  "agent.archived": "deleted",
  "agent.approved": "approved",
  "agent.version_restored": "restored an earlier version of",
  "agent.activated": "put online",
  "agent.activation_failed": "couldn't put online",
  "agent.deactivated": "took offline",
  "agent.version_deployed": "changed the version in use of",
  "workspace.retention_changed": "changed how long call records are kept",
  "workspace.exported": "exported the workspace's data",
  "agent.designed": "designed",
  "agent.flow_edited": "edited the call flow of",
  "agent.prompt_changed": "changed the prompt of",
  "agent.voice_changed": "changed the voice or languages of",
  "agent.tools_connected": "connected the tools of",
  "integration.created": "added an integration",
  "integration.updated": "changed an integration",
  "integration.deleted": "deleted an integration",
  "document.uploaded": "uploaded a document",
  "document.deleted": "deleted a document",
};

/** The hero's headline and line for the next step to do. */
const NEXT = {
  hire: {
    title: "Hire your first AI employee",
    text: "Describe the job in your own words, answer a few questions, then review your employee.",
    cta: "Hire an employee",
  },
  setup: {
    title: "Finish setting up your employee",
    text: "Check its call flow and voice, test it, then approve it.",
    cta: "Continue setup",
  },
  online: {
    title: "Put your employee online",
    text: "Once it's approved, put it online so it can start taking calls.",
    cta: "Open employees",
  },
  call: {
    title: "Ready for your first real call",
    text: "Calls from callers on the phone show up in Conversations as they happen.",
    cta: "Open conversations",
  },
};

export default function HomePage() {
  return (
    <>
      <PageHeader
        title="Home"
        description="Your setup, your calls, and where to go next."
        icon={HouseIcon}
      />
      <PageBody>
        <div className="mx-auto flex min-w-0 w-full max-w-5xl flex-col">
          <Suspense fallback={<HomeSkeleton />}>
            <Home />
          </Suspense>
        </div>
      </PageBody>
    </>
  );
}

export async function Home() {
  const scope = await requireOrg();
  const [agents, { counts, activity }, recent, month] = await Promise.all([
    listAgents(scope),
    overview(scope),
    listCalls(scope),
    callAnalytics(scope, { days: 30 }),
  ]);
  // Test calls from the dashboard are browser calls; a real caller comes in over the phone.
  // The list is capped. A phone call outside this sample cannot be disproved when the count is higher.
  const hasConfirmedPhoneCall = recent.some((c) => c.channel === "phone");
  const callEvidence = hasConfirmedPhoneCall
    ? "confirmed-phone"
    : (recent[0]?.matching ?? 0) > CALL_LIST_LIMIT
      ? "uncertain"
      : "confirmed-none";
  const realCall = callEvidence === "confirmed-phone";
  const steps = homeSteps({
    agents: agents.map((a) => ({
      status: a.status,
      group: STATUS_INFO[a.status].group,
    })),
    realCall,
  });
  const next = steps.find((s) => !s.done);
  const setupHero = next
    ? { ...NEXT[next.id], href: next.href }
    : {
        title: "Your employees are taking calls",
        text: "See how they're doing, and what callers asked for.",
        cta: "See performance",
        href: "/analytics",
      };
  const hero =
    callEvidence === "uncertain" && next?.id === "call"
      ? {
          title: "Review your call history",
          text: "Only the newest 100 conversations were reviewed. Check Conversations for the complete history before confirming your first phone call.",
          cta: "Review conversations",
          href: "/calls",
        }
      : setupHero;

  return (
    <DashboardPresentation
      agentCount={agents.length}
      activity={activity}
      callEvidence={callEvidence}
      counts={counts}
      hero={hero}
      month={month}
      next={next}
      steps={steps}
      verbs={VERBS}
    />
  );
}

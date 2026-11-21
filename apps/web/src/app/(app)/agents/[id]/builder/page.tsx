import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";

import { Conversation } from "@/app/(app)/agents/[id]/builder/conversation";
import { GenerateButton } from "@/app/(app)/agents/[id]/builder/generate-button";
import {
  hoursLine,
  LIST_FIELDS,
} from "@/app/(app)/agents/[id]/builder/requirement-fields";
import { RequirementsForm } from "@/app/(app)/agents/[id]/builder/requirements-form";
import { AgentSetupProgress } from "@/app/(app)/agents/[id]/setup-progress";
import { ButtonLink } from "@/components/button-link";
import { PageHeader } from "@/components/page";
import { StatusBadge } from "@/components/status-badge";
import { Skeleton } from "@/components/ui/skeleton";
import { agentTypeLabel, LANGUAGE_NAMES } from "@/lib/format";
import { getAgent } from "@/server/agents/agents";
import { getBuilder } from "@/server/builder/builder";
import {
  requirementProblems,
  stillNeeded,
} from "@/server/builder/requirements";
import type { Requirements } from "@/server/builder/schemas";
import { requireOrg } from "@/server/tenancy";

export const metadata: Metadata = { title: "Agent builder" };

export default function BuilderPage({
  params,
}: PageProps<"/agents/[id]/builder">) {
  return (
    <Suspense fallback={<BuilderSkeleton />}>
      <Builder params={params} />
    </Suspense>
  );
}

async function Builder({
  params,
}: Pick<PageProps<"/agents/[id]/builder">, "params">) {
  const { id } = await params;
  const parsed = z.uuid().safeParse(id);
  if (!parsed.success) notFound();
  const scope = await requireOrg();
  const [found, agent] = await Promise.all([
    getBuilder(scope, parsed.data),
    getAgent(scope, parsed.data),
  ]);
  if (!found || !agent) notFound();
  const { session } = found;
  const r = session.requirements;
  const needed = stillNeeded(r);
  const problems = requirementProblems(r);

  return (
    <div className="flex flex-col lg:h-full">
      <PageHeader title={found.agent.name}>
        <StatusBadge status={found.agent.status} />
        <ButtonLink href={`/agents/${id}`} variant="outline" size="sm">
          Agent page
        </ButtonLink>
      </PageHeader>
      <AgentSetupProgress agentId={id} current="questions" />
      <div className="grid flex-1 gap-4 p-4 md:p-6 lg:min-h-0 lg:grid-cols-[minmax(0,1fr)_22rem] lg:grid-rows-[minmax(0,1fr)]">
        <Conversation agentId={id} messages={session.messages} />
        <aside
          aria-label="What the builder knows"
          className="flex flex-col gap-4 overflow-y-auto"
        >
          <section className="flex flex-col gap-3 rounded-xl border bg-card p-4">
            <h2 className="font-semibold">What the builder knows</h2>
            <Known requirements={r} />
            {needed.length > 0 && (
              <div className="flex flex-col gap-1">
                <h3 className="text-xs font-medium text-muted-foreground">
                  Needed before generating
                </h3>
                <ul className="list-disc pl-5">
                  {needed.map((n) => (
                    <li key={n.label}>
                      {n.label}.{" "}
                      <span className="text-muted-foreground">{n.why}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {problems.length > 0 && (
              <div className="flex flex-col gap-1">
                <h3 className="text-xs font-medium text-destructive">
                  Check these
                </h3>
                <ul className="list-disc pl-5">
                  {problems.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              </div>
            )}
            {session.missing.length > 0 && (
              <div className="flex flex-col gap-1">
                <h3 className="text-xs font-medium text-muted-foreground">
                  Optional: still useful to know
                </h3>
                <ul className="list-disc pl-5">
                  {session.missing.map((m) => (
                    <li key={m}>{m}</li>
                  ))}
                </ul>
              </div>
            )}
            <details className="group">
              <summary className="cursor-pointer font-medium">
                Edit what the builder knows
              </summary>
              <div className="pt-3">
                <RequirementsForm
                  key={session.messages.length} // a builder reply may change what's shown
                  agentId={id}
                  requirements={r}
                />
              </div>
            </details>
          </section>
          <GenerateButton
            agentId={id}
            ready={needed.length === 0 && problems.length === 0}
            hasDesign={Boolean(agent.spec)}
          />
        </aside>
      </div>
    </div>
  );
}

/** The requirements as a short readable list; empty items are left out until they're known. */
function Known({ requirements: r }: { requirements: Requirements }) {
  const languages = [r.primary_language, ...r.other_languages]
    .filter((l) => l !== null)
    .map((l) => LANGUAGE_NAMES[l]);
  const hours = r.opening_hours.map(hoursLine);
  const items: [string, string | string[] | null][] = [
    [
      "Business",
      [r.business_name, r.business_type].filter(Boolean).join(" · ") || null,
    ],
    ["Agent", r.agent_type ? agentTypeLabel(r.agent_type) : null],
    ["Purpose", r.purpose],
    ["Callers", r.target_customers],
    [
      "Languages",
      languages.length
        ? languages.join(", ") +
          (r.language_switching ? " (callers can switch)" : "")
        : null,
    ],
    ["Style", r.communication_style],
    ["Area served", r.service_area],
    ["Opening hours", hours],
    ["Time zone", r.timezone],
    [
      "Longest call",
      r.max_call_minutes === null ? null : `${r.max_call_minutes} minutes`,
    ],
    ["Who takes over", r.handoff_contact],
    ...(
      Object.entries(LIST_FIELDS) as [keyof typeof LIST_FIELDS, string][]
    ).map(([key, label]): [string, string[]] => [label, r[key]]),
  ];
  const known = items.filter(([, v]) =>
    Array.isArray(v) ? v.length > 0 : Boolean(v),
  );
  if (known.length === 0)
    return (
      <p className="text-muted-foreground">
        Nothing yet. It fills in as you talk.
      </p>
    );
  return (
    <dl className="flex flex-col gap-2">
      {known.map(([label, value]) => (
        <div key={label}>
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd>{Array.isArray(value) ? value.join("; ") : value}</dd>
        </div>
      ))}
    </dl>
  );
}

function BuilderSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading builder"
      className="grid gap-4 p-4 md:p-6 lg:grid-cols-[1fr_22rem]"
    >
      <Skeleton className="h-96 rounded-xl" />
      <Skeleton className="h-64 rounded-xl" />
    </div>
  );
}

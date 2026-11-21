import { LightbulbIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { z } from "zod";

import { RecommendationActions } from "@/app/(app)/improvements/recommendation-actions";
import { FormField } from "@/components/form-field";
import { PageBody, PageHeader } from "@/components/page";
import { Section } from "@/components/section";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDate, formatDateTime } from "@/lib/format";
import { ISSUE_KINDS } from "@/lib/improvements";
import { listAgents } from "@/server/agents/agents";
import {
  type Evidence,
  listImprovements,
  MIN_CALLS,
} from "@/server/improvements/recommendations";
import { requireOrg } from "@/server/tenancy";

// The Improvement Center (new_features.md 3.2): what the analysed calls suggest changing, with the evidence, and
// the owner's decision. Nothing changes an agent until someone approves, and then only its draft.

export const metadata: Metadata = { title: "Improvements" };

type Recommendation = Awaited<
  ReturnType<typeof listImprovements>
>["recommendations"][number];

export default function ImprovementsPage({
  searchParams,
}: PageProps<"/improvements">) {
  return (
    <>
      <PageHeader title="Improvements" />
      <PageBody>
        <div className="flex max-w-4xl flex-col gap-6">
          <p className="text-muted-foreground">
            After each phone call, the AI checks what the agent could do better.
            A problem seen in at least {MIN_CALLS} calls becomes a
            recommendation. Nothing changes until you approve it, and an
            approved change goes into a new draft version that you test and
            approve as usual. Test calls only count when you analyse them from
            their page, and never become recommendations.
          </p>
          <Suspense
            fallback={
              <Skeleton
                role="status"
                aria-label="Loading recommendations"
                className="h-40 rounded-xl"
              />
            }
          >
            <Improvements searchParams={searchParams} />
          </Suspense>
        </div>
      </PageBody>
    </>
  );
}

async function Improvements({
  searchParams,
}: Pick<PageProps<"/improvements">, "searchParams">) {
  const params = z
    .object({ agent: z.uuid().optional().catch(undefined) })
    .parse(await searchParams);
  const scope = await requireOrg();
  const agents = await listAgents(scope);
  const agent = agents.find((a) => a.id === params.agent);
  const { recommendations, earlySignals } = await listImprovements(
    scope,
    agent?.id,
  );
  const open = recommendations.filter((r) => r.status === "open");

  return (
    <div className="flex flex-col gap-8">
      <form className="flex flex-wrap items-end gap-3">
        <div className="w-full sm:w-56">
          <FormField id="agent" label="Agent">
            {(control) => (
              <NativeSelect
                {...control}
                name="agent"
                defaultValue={agent?.id ?? ""}
                className="w-full"
              >
                <NativeSelectOption value="">All agents</NativeSelectOption>
                {agents.map((a) => (
                  <NativeSelectOption key={a.id} value={a.id}>
                    {a.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            )}
          </FormField>
        </div>
        <Button type="submit" variant="outline">
          Show
        </Button>
      </form>

      {recommendations.length === 0 && earlySignals.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <LightbulbIcon />
            </EmptyMedia>
            <EmptyTitle>Nothing to improve yet</EmptyTitle>
            <EmptyDescription>
              Recommendations appear once phone calls have been analysed. Each
              phone call is checked after it ends; test calls aren&apos;t.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <>
          <Section
            title="Recommendations"
            description="Changes to approve, reject or snooze. Approving adds the change to the agent's draft; the live version keeps running until you approve the new one."
          >
            <Cards
              list={open.filter((r) => !r.snoozed)}
              empty="No open recommendations."
            />
          </Section>
          <Section
            title="Early signals"
            description={`Problems seen in fewer than ${MIN_CALLS} calls, or waiting for their proposal. They can't be approved yet, so one unusual call doesn't change the agent.`}
          >
            {earlySignals.length ? (
              <ul className="divide-y rounded-xl border bg-card">
                {earlySignals.map((s) => (
                  <li
                    key={`${s.agentId}|${s.key}`}
                    className="flex flex-col gap-2 px-4 py-3"
                  >
                    <p className="font-medium">{ISSUE_KINDS[s.kind]}</p>
                    <p className="text-xs text-muted-foreground">
                      {s.agent}
                      {s.stepId && ` · step ${s.stepId}`} · seen in{" "}
                      {s.calls.length} {s.calls.length === 1 ? "call" : "calls"}
                      {s.calls.length >= MIN_CALLS &&
                        " · proposal not written yet"}
                    </p>
                    <p className="wrap-break-word">{s.calls[0]!.detail}</p>
                    <SupportingCalls calls={s.calls} />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-muted-foreground">None.</p>
            )}
          </Section>
          <Section
            title="Snoozed"
            description="Hidden until their date, then back with the recommendations."
          >
            <Cards
              list={open.filter((r) => r.snoozed)}
              empty="Nothing snoozed."
            />
          </Section>
          <Section
            title="Decided"
            description="Approved and rejected recommendations. A rejected problem isn't proposed again."
          >
            <Cards
              list={recommendations.filter((r) => r.status !== "open")}
              empty="Nothing decided yet."
            />
          </Section>
        </>
      )}
    </div>
  );
}

function Cards({ list, empty }: { list: Recommendation[]; empty: string }) {
  if (list.length === 0)
    return <p className="text-muted-foreground">{empty}</p>;
  return (
    <ul className="flex flex-col gap-4">
      {list.map((r) => (
        <RecommendationCard key={r.id} r={r} />
      ))}
    </ul>
  );
}

const CONFIDENCE = { low: "Low", medium: "Medium", high: "High" };

function RecommendationCard({ r }: { r: Recommendation }) {
  const change = r.change;
  const target =
    change.kind === "guardrail"
      ? "New rule for the whole agent"
      : `Step ${change.node_id}: ${change.field === "say" ? "what it says" : "its instructions"}`;
  return (
    <li className="flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-4">
      <div className="flex flex-col gap-1">
        <h3 id={`${r.id}-title`} className="font-medium wrap-break-word">
          {r.title}
        </h3>
        <p className="text-xs text-muted-foreground">
          {r.agent} · {ISSUE_KINDS[r.kind]} · seen in {r.evidence.length} of{" "}
          {r.analysed} analysed calls · confidence {CONFIDENCE[r.confidence]}
        </p>
      </div>
      <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-[max-content_1fr]">
        <dt className="text-muted-foreground">Why</dt>
        <dd className="min-w-0 wrap-break-word">{r.why}</dd>
        <dt className="text-muted-foreground">Estimated impact</dt>
        <dd className="min-w-0 wrap-break-word">{r.impact}</dd>
        <dt className="text-muted-foreground">Risks</dt>
        <dd className="min-w-0 wrap-break-word">{r.risks}</dd>
      </dl>
      <div className="flex flex-col gap-2">
        <p className="font-medium">Proposed change: {target}</p>
        {change.kind === "node_text" && (
          <p className="wrap-break-word text-muted-foreground">
            Now: {change.before ?? "(empty)"}
          </p>
        )}
        <blockquote className="border-l-2 pl-3 wrap-break-word">
          {change.after}
        </blockquote>
      </div>
      <SupportingCalls calls={r.evidence} />
      {r.status === "open" ? (
        <>
          {r.snoozed && r.snoozedUntil && (
            <p>Snoozed until {formatDate(r.snoozedUntil)}.</p>
          )}
          {r.evidence.length < MIN_CALLS && (
            <p className="text-muted-foreground">
              Its supporting calls have dropped under {MIN_CALLS} (deleted calls
              go with their analysis), so it can&apos;t be approved.
            </p>
          )}
          <RecommendationActions
            id={r.id}
            titleId={`${r.id}-title`}
            agentId={r.agentId}
            text={change.after}
            textLabel={
              change.kind === "guardrail" ? "The new rule" : "The new text"
            }
            approvable={r.evidence.length >= MIN_CALLS}
          />
        </>
      ) : (
        <p>
          {r.status === "approved" ? "Approved" : "Rejected"}
          {r.decidedByName && ` by ${r.decidedByName}`}
          {r.decidedAt && ` on ${formatDateTime(r.decidedAt)}`}
          {r.appliedVersion !== null && (
            <>
              , added to version {r.appliedVersion}, a draft. Scenario tests
              aren&apos;t run automatically: run them and approve the version on
              the{" "}
              <Link
                href={`/agents/${r.agentId}/review`}
                className="underline underline-offset-4"
              >
                Review page
              </Link>
            </>
          )}
          .
        </p>
      )}
    </li>
  );
}

const SHOWN_CALLS = 20;

function SupportingCalls({ calls }: { calls: Evidence[] }) {
  if (calls.length === 0)
    return (
      <p className="text-muted-foreground">
        Its supporting calls have been deleted.
      </p>
    );
  return (
    <details className="group">
      <summary className="w-fit cursor-pointer font-medium">
        Supporting conversations ({calls.length})
      </summary>
      <ul className="flex flex-col gap-2 pt-3">
        {calls.slice(0, SHOWN_CALLS).map((c) => (
          <li key={c.callId} className="flex flex-col gap-1">
            <Link
              href={`/calls/${c.callId}`}
              className="w-fit underline underline-offset-4"
            >
              Call on {formatDateTime(c.startedAt)}
            </Link>
            <p className="wrap-break-word text-muted-foreground">
              {c.quote ? `“${c.quote}” · ` : ""}
              {c.detail}
            </p>
          </li>
        ))}
        {calls.length > SHOWN_CALLS && (
          <li className="text-muted-foreground">
            and {calls.length - SHOWN_CALLS} more
          </li>
        )}
      </ul>
    </details>
  );
}

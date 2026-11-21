import { ChartColumnIcon } from "lucide-react";
import type { Metadata } from "next";
import { Suspense } from "react";

import { FormField } from "@/components/form-field";
import { PageBody, PageHeader } from "@/components/page";
import { Section } from "@/components/section";
import { StatTiles } from "@/components/stat-tiles";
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
import { formatPercent, formatSeconds, LANGUAGE_NAMES } from "@/lib/format";
import { listAgents } from "@/server/agents/agents";
import { callAnalytics } from "@/server/calls/analytics";
import { CallFilters, OUTCOMES } from "@/server/calls/filters";
import { requireOrg } from "@/server/tenancy";

import { PeriodControl } from "./period-control";
import { Breakdowns, Quality, Technical } from "./sections";

// The brief's call metrics for a period, narrowed by agent, language and outcome: one filter row above everything
// it scopes (src/server/calls/analytics.ts). Headline numbers first as stat tiles, then the charts (each mark links
// to its calls), then the technical figures, folded away. Only what the stored calls can tell.

export const metadata: Metadata = { title: "Performance" };

export default function AnalyticsPage({
  searchParams,
}: PageProps<"/analytics">) {
  return (
    <>
      <PageHeader
        title="Performance"
        icon={ChartColumnIcon}
        description="How your agents' calls went: how many, how they ended and how fast the agents replied."
      />
      <PageBody>
        <Suspense
          fallback={
            <Skeleton
              role="status"
              aria-label="Loading analytics"
              className="h-96 max-w-6xl rounded-xl"
            />
          }
        >
          <Analytics searchParams={searchParams} />
        </Suspense>
      </PageBody>
    </>
  );
}

async function Analytics({
  searchParams,
}: Pick<PageProps<"/analytics">, "searchParams">) {
  const params = CallFilters.parse(await searchParams);
  const days = params.days ?? 30;
  const scope = await requireOrg();
  const agents = await listAgents(scope);
  const agent = agents.find((a) => a.id === params.agent);
  const slice = {
    days,
    agent: agent?.id,
    language: params.language,
    outcome: params.outcome,
  };
  const stats = await callAnalytics(scope, slice);
  const languages: [string, string][] = Object.entries(LANGUAGE_NAMES);
  const other = slice.language !== "none" && slice.language;
  if (other && !(other in LANGUAGE_NAMES)) languages.push([other, other]); // a code the runtime reported

  return (
    <div className="flex max-w-6xl flex-col gap-6">
      <div className="flex flex-wrap items-end gap-3">
      <PeriodControl days={days} />
      <form className="flex flex-wrap items-end gap-3">
        <input type="hidden" name="days" value={days} />
        <Filter id="agent" label="Agent" value={agent?.id ?? ""}>
          <NativeSelectOption value="">All agents</NativeSelectOption>
          {agents.map((a) => (
            <NativeSelectOption key={a.id} value={a.id}>
              {a.name}
            </NativeSelectOption>
          ))}
        </Filter>
        <Filter id="language" label="Language" value={slice.language ?? ""}>
          <NativeSelectOption value="">All languages</NativeSelectOption>
          {languages.map(([code, name]) => (
            <NativeSelectOption key={code} value={code}>
              {name}
            </NativeSelectOption>
          ))}
          <NativeSelectOption value="none">Not detected</NativeSelectOption>
        </Filter>
        <Filter id="outcome" label="Outcome" value={slice.outcome ?? ""}>
          <NativeSelectOption value="">All outcomes</NativeSelectOption>
          {Object.entries(OUTCOMES).map(([key, label]) => (
            <NativeSelectOption key={key} value={key}>
              {label}
            </NativeSelectOption>
          ))}
        </Filter>
        <Button type="submit" variant="outline">
          Show
        </Button>
      </form>
      </div>
      <p className="-mt-4 text-muted-foreground">
        Calls that started in the last {days} days, India time
        {agent ? `, with ${agent.name}` : ""}. Test calls from the Test page
        count too.
      </p>

      {stats.calls === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <ChartColumnIcon />
            </EmptyMedia>
            <EmptyTitle>No calls match</EmptyTitle>
            <EmptyDescription>
              Try a longer period or fewer filters. Numbers appear as calls come
              in, test calls included.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <>
          <Section
            title="At a glance"
            description="How many calls, and how they went."
          >
            <StatTiles
              className="xl:grid-cols-5"
              tiles={[
                {
                  label: "Total calls",
                  value: stats.calls,
                  note: `In the last ${days} days`,
                },
                {
                  label: "Connected",
                  value: stats.connected,
                  note: `${formatPercent(stats.connected / stats.calls)} · the caller said something`,
                },
                {
                  label: "Successful",
                  value: stats.successful,
                  note: "The agent finished the call",
                },
                {
                  label: "Average length",
                  note: "Of finished calls",
                  value:
                    stats.averageSeconds === null
                      ? "–"
                      : formatSeconds(stats.averageSeconds),
                },
                {
                  label: "Completion rate",
                  value: formatPercent(stats.completionRate),
                  note: "Finished calls that reached the flow's end",
                },
              ]}
            />
            <p className="text-muted-foreground">
              Not available yet: qualified leads, calling cost, cost per lead
              and campaigns. They need phone calling and campaigns, which
              aren&apos;t built yet.
            </p>
          </Section>

          <Section
            title="Breakdowns"
            description="Select a bar, dot or cell to see the calls it counts (intents excepted)."
          >
            <Breakdowns stats={stats} slice={slice} showAgent={!agent} />
          </Section>

          <Quality stats={stats} />

          <Technical stats={stats} />
        </>
      )}
    </div>
  );
}

function Filter({
  id,
  label,
  value,
  children,
}: {
  id: string;
  label: string;
  value: string;
  children: React.ReactNode;
}) {
  return (
    <div className="w-full sm:w-48">
      <FormField id={id} label={label}>
        {(control) => (
          <NativeSelect
            {...control}
            name={id}
            defaultValue={value}
            className="w-full"
          >
            {children}
          </NativeSelect>
        )}
      </FormField>
    </div>
  );
}

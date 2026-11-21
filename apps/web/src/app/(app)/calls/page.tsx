import { MessagesSquareIcon, PhoneIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { z } from "zod";

import { ButtonLink } from "@/components/button-link";
import { FormField } from "@/components/form-field";
import { PageBody, PageHeader } from "@/components/page";
import { StatTiles } from "@/components/stat-tiles";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import {
  formatDate,
  formatDateTime,
  formatPercent,
  formatSeconds,
  LANGUAGE_NAMES,
  languageName,
} from "@/lib/format";
import { listAgents } from "@/server/agents/agents";
import {
  CALL_LIST_LIMIT,
  callKind,
  callResult,
  getCall,
  listCalls,
} from "@/server/calls/calls";
import {
  CallFilters,
  DURATIONS,
  hourRange,
  isFiltered,
  OUTCOMES,
  outcomeOf,
  PERIODS,
  WEEKDAYS,
} from "@/server/calls/filters";
import { requireOrg } from "@/server/tenancy";

import { CallDetail } from "./call-detail";
import { CallsSkeleton } from "./calls-skeleton";
import { type CallRow, CallsView } from "./calls-view";

// Conversations: every call the workspace's agents took, from the stored calls only. The filters are the URL's
// (as Performance's drill-downs set them, read on the server); search, kind, sort, columns and CSV work on the
// rows already loaded. ?call=<id> opens that call in the side drawer.

export const metadata: Metadata = { title: "Conversations" };

export default function CallsPage({ searchParams }: PageProps<"/calls">) {
  return (
    <>
      <PageHeader
        title="Conversations"
        icon={MessagesSquareIcon}
        description="Every call your agents took, newest first: what was said and how it went."
      />
      <PageBody>
        <Suspense fallback={<CallsSkeleton />}>
          <CallList searchParams={searchParams} />
        </Suspense>
      </PageBody>
    </>
  );
}

async function CallList({
  searchParams,
}: Pick<PageProps<"/calls">, "searchParams">) {
  const params = await searchParams;
  const filters = CallFilters.parse(params); // a chart's drill-down from Performance, or an agent's calls
  const open = z.uuid().safeParse(params.call).data ?? null;
  const scope = await requireOrg();
  const [list, agents] = await Promise.all([
    listCalls(scope, filters),
    listAgents(scope),
  ]);
  // The drawer only opens over a list of calls: with none, the linked call isn't fetched.
  const opened = open && list.length ? await getCall(scope, open) : undefined;
  const filtered = isFiltered(filters);
  const matching = list[0]?.matching ?? 0;

  const rows: CallRow[] = list.map((call) => {
    const seconds = call.endedAt
      ? (call.endedAt.getTime() - call.startedAt.getTime()) / 1000
      : null;
    return {
      id: call.id,
      agent: call.agent,
      version: call.version,
      user: call.user,
      kind: callKind(call),
      phone: call.channel === "phone",
      result: callResult(call),
      outcome: outcomeOf(call),
      when: formatDateTime(call.startedAt),
      startedAt: call.startedAt.getTime(),
      seconds,
      length: seconds === null ? "" : formatSeconds(seconds),
      language: languageName(call.language) ?? "",
    };
  });
  const finished = rows.flatMap((r) => (r.seconds === null ? [] : [r.seconds]));
  const of =
    matching > list.length ? `Of the newest ${list.length}` : "Of these calls";

  const languages: [string, string][] = Object.entries(LANGUAGE_NAMES);
  const other = filters.language !== "none" && filters.language;
  if (other && !(other in LANGUAGE_NAMES)) languages.push([other, other]); // a code the runtime reported

  const form = (
    <form className="flex flex-wrap items-end gap-3">
      {/* a drill-down's day, weekday or hour stays set while the other filters change */}
      {filters.date && <input type="hidden" name="date" value={filters.date} />}
      {filters.weekday !== undefined && (
        <input type="hidden" name="weekday" value={filters.weekday} />
      )}
      {filters.hour !== undefined && (
        <input type="hidden" name="hour" value={filters.hour} />
      )}
      <Filter id="days" label="Period" value={String(filters.days ?? "")}>
        <NativeSelectOption value="">Any time</NativeSelectOption>
        {PERIODS.map((d) => (
          <NativeSelectOption key={d} value={String(d)}>
            Last {d} days
          </NativeSelectOption>
        ))}
      </Filter>
      <Filter id="agent" label="Agent" value={filters.agent ?? ""}>
        <NativeSelectOption value="">All agents</NativeSelectOption>
        {agents.map((a) => (
          <NativeSelectOption key={a.id} value={a.id}>
            {a.name}
          </NativeSelectOption>
        ))}
      </Filter>
      <Filter id="outcome" label="Outcome" value={filters.outcome ?? ""}>
        <NativeSelectOption value="">All outcomes</NativeSelectOption>
        {Object.entries(OUTCOMES).map(([key, label]) => (
          <NativeSelectOption key={key} value={key}>
            {label}
          </NativeSelectOption>
        ))}
      </Filter>
      <Filter id="language" label="Language" value={filters.language ?? ""}>
        <NativeSelectOption value="">All languages</NativeSelectOption>
        {languages.map(([code, name]) => (
          <NativeSelectOption key={code} value={code}>
            {name}
          </NativeSelectOption>
        ))}
        <NativeSelectOption value="none">Not detected</NativeSelectOption>
      </Filter>
      <Filter id="duration" label="Length" value={filters.duration ?? ""}>
        <NativeSelectOption value="">Any length</NativeSelectOption>
        {DURATIONS.map((d) => (
          <NativeSelectOption key={d.key} value={d.key}>
            {d.label}
          </NativeSelectOption>
        ))}
      </Filter>
      <Button type="submit" variant="outline">
        Show
      </Button>
    </form>
  );

  const shown = filtered && (
    <p>
      {describe(filters, list[0]?.agent)}.{" "}
      <Link href="/calls" className="rounded-sm underline underline-offset-4">
        All calls
      </Link>
    </p>
  );

  return (
    <div className="flex flex-col gap-4">
      <StatTiles
        className="lg:grid-cols-3"
        tiles={[
          {
            label: "Calls",
            value: matching,
            note: filtered ? "Match these filters" : "All calls so far",
          },
          {
            label: "Ended by the agent",
            value: formatPercent(
              rows.length
                ? rows.filter((r) => r.outcome === "ended").length / rows.length
                : null,
            ),
            note: of,
          },
          {
            label: "Average length",
            value: finished.length
              ? formatSeconds(
                  finished.reduce((a, b) => a + b, 0) / finished.length,
                )
              : "–",
            note: `${of}, finished ones`,
          },
        ]}
      />
      {list.length === 0 ? (
        <>
          {form}
          {shown}
          <Empty className="border">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <PhoneIcon />
              </EmptyMedia>
              <EmptyTitle>
                {filtered ? "No calls match" : "No calls yet"}
              </EmptyTitle>
              <EmptyDescription>
                Calls appear here once they end, test calls from an agent&apos;s
                Test page included.
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              {filtered ? (
                <ButtonLink href="/calls" variant="outline">
                  Show all calls
                </ButtonLink>
              ) : (
                <ButtonLink href="/agents" variant="outline">
                  Go to your agents
                </ButtonLink>
              )}
            </EmptyContent>
          </Empty>
        </>
      ) : (
        <CallsView
          rows={rows}
          filters={form}
          notes={
            <>
              {shown}
              {matching > list.length && (
                <p className="text-muted-foreground">
                  The newest {CALL_LIST_LIMIT} of {matching} calls.
                </p>
              )}
            </>
          }
          initialOpen={open}
          detail={
            open
              ? {
                  id: open,
                  node: opened ? (
                    <CallDetail call={opened} />
                  ) : (
                    <p className="text-muted-foreground">
                      This call isn&apos;t in your workspace, or it was deleted.
                    </p>
                  ),
                }
              : null
          }
        />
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
    <div className="w-full sm:w-40">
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

/** The filters in words: "Calls of Lakshmi Gas helpline · last 30 days · Telugu". */
function describe(f: CallFilters, agent: string | undefined) {
  return [
    f.agent ? `Calls of ${agent ?? "this agent"}` : "Calls",
    f.days && `last ${f.days} days`,
    f.date && formatDate(new Date(`${f.date}T00:00:00+05:30`)),
    f.weekday !== undefined && WEEKDAYS[f.weekday],
    f.hour !== undefined && hourRange(f.hour),
    f.language &&
      (f.language === "none"
        ? "language not detected"
        : languageName(f.language)),
    f.outcome && OUTCOMES[f.outcome].toLowerCase(),
    f.duration &&
      DURATIONS.find((d) => d.key === f.duration)!.label.toLowerCase(),
  ]
    .filter(Boolean)
    .join(" · ");
}

import { ChevronRightIcon } from "lucide-react";

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatMs, formatPercent, languageName } from "@/lib/format";
import { CHECKS, FOLLOW_UPS_LABEL, RUBRIC } from "@/lib/quality";
import {
  type callAnalytics,
  FIRST_AUDIO_TARGET_MS,
} from "@/server/calls/analytics";
import { type CallFilters, callsHref, OUTCOMES } from "@/server/calls/filters";

import {
  BarList,
  ChartGroup,
  ChartPanel,
  Columns,
  Heatmap,
  Numbers,
} from "./charts";
import { MetricStrip } from "./metric-strip";
import { CallsOverTime, Funnel, OutcomesBar } from "./trends";

// The analytics page's charts and its technical figures, all over the same filtered calls (`slice`).

type Stats = Awaited<ReturnType<typeof callAnalytics>>;

const DAY = new Intl.DateTimeFormat("en-IN", {
  day: "numeric",
  month: "short",
  timeZone: "UTC", // the dates are India-time days already
});

export function Breakdowns({
  stats,
  slice,
  showAgent,
}: {
  stats: Stats;
  slice: CallFilters;
  showAgent: boolean;
}) {
  const days = stats.perDay.map((d) => ({
    label: DAY.format(new Date(d.date)),
    calls: d.calls,
    href: callsHref({ ...slice, date: d.date }),
  }));
  const finished = stats.durations.reduce((sum, d) => sum + d.calls, 0);
  const severalAgents = new Set(stats.intents.map((i) => i.agent)).size > 1;
  const share = (n: number) => (stats.calls ? n / stats.calls : null);
  const stages = [
    { stage: "Calls", count: stats.calls, href: callsHref(slice) },
    { stage: "Connected", count: stats.connected }, // the call list has no filter for it
    {
      stage: "Successful",
      count: stats.successful,
      href: callsHref({ ...slice, outcome: "ended" }),
    },
  ].map((s) => ({ ...s, share: share(s.count) }));
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <ChartPanel
        title="Calls over time"
        description="Calls per day. Select a day to see its calls."
        empty={false}
        className="lg:col-span-2"
      >
        <CallsOverTime days={days} />
        <Numbers
          head={["Day", "Calls"]}
          rows={days
            .filter((d) => d.calls)
            .map((d) => [d.label, d.calls, d.href])}
        />
      </ChartPanel>
      <ChartPanel
        title="Conversion funnel"
        description="Of all calls, how many connected (the caller said something) and how many the agent finished."
        empty={false}
      >
        <Funnel stages={stages} />
        <Numbers
          head={["Stage", "Calls"]}
          rows={stages.map((s) => [s.stage, s.count, s.href])}
        />
      </ChartPanel>
      <ChartPanel
        title="Outcomes"
        description="How each call ended."
        empty={false}
      >
        <OutcomesBar
          outcomes={stats.outcomes.map((o) => ({
            outcome: o.outcome,
            label: OUTCOMES[o.outcome],
            calls: o.calls,
            href: callsHref({ ...slice, outcome: o.outcome }),
          }))}
        />
      </ChartPanel>
      <ChartPanel
        title="Call length"
        description="Finished calls by how long they lasted."
        empty={finished === 0 && "No call in this view has finished yet."}
      >
        <Columns
          columns={stats.durations.map((d) => ({
            ...d,
            href: callsHref({ ...slice, duration: d.key }),
          }))}
        />
      </ChartPanel>
      <ChartPanel
        title="Languages"
        description="The language each call was held in."
        empty={false}
      >
        <BarList
          bars={stats.languages.map((l) => ({
            key: l.language ?? "none",
            label: languageName(l.language) ?? "Not detected",
            calls: l.calls,
            href: callsHref({ ...slice, language: l.language ?? "none" }),
          }))}
        />
      </ChartPanel>
      <ChartPanel
        title="Agents"
        description="Calls each agent took, and how many it finished."
        empty={false}
      >
        <BarList
          bars={stats.agents.map((a) => ({
            key: a.agentId,
            label: a.agent,
            note: `${a.successful} successful`,
            calls: a.calls,
            href: callsHref({ ...slice, agent: a.agentId }),
          }))}
        />
      </ChartPanel>
      <ChartPanel
        title="When calls come in"
        description="Calls by weekday and hour, India time."
        empty={false}
        className="lg:col-span-2"
      >
        <Heatmap
          grid={stats.byHour}
          href={(weekday, hour) => callsHref({ ...slice, weekday, hour })}
        />
      </ChartPanel>
      <ChartPanel
        title="What callers wanted"
        description="The branch each call took after the agent's intent step, as named in its design."
        empty={
          stats.intents.length === 0 &&
          "No call got past an intent step in this view."
        }
        className="lg:col-span-2"
      >
        <BarList
          bars={stats.intents.map((i) => ({
            key: `${i.agent}\n${i.intent}`,
            label: i.intent,
            note: showAgent && severalAgents ? i.agent : undefined,
            calls: i.calls,
          }))}
        />
      </ChartPanel>
    </div>
  );
}

/**
 * Per-check pass rates over these calls: measured ones apart from the AI's verdicts, no overall score.
 * shortcut: no link to each check's calls (the call list has no filter on events or verdicts); add one if asked.
 */
export function Quality({ stats }: { stats: Stats }) {
  const { measured, judged, judgedCalls } = stats.quality;
  return (
    <ChartGroup
      title="Call quality"
      description="For each check, how many of the calls it applied to passed. Calls a check didn't apply to aren't counted."
    >
      <RateTable
        title="Measured from the call"
        note="Read from what each call recorded, without the AI."
        rows={measured.map((r) => ({ ...r, label: CHECKS[r.key] }))}
        empty="No check applied to these calls yet."
      />
      <RateTable
        title="Judged by AI"
        note={
          judgedCalls
            ? `The AI's reading of ${judgedCalls} analysed call${judgedCalls === 1 ? "" : "s"}; it can be wrong.`
            : "The AI's reading of analysed calls; it can be wrong."
        }
        rows={judged.map((r) => ({
          ...r,
          label:
            r.key === "follow_ups"
              ? `${FOLLOW_UPS_LABEL} (promises found by AI, status marked by your team)`
              : RUBRIC[r.key].label,
        }))}
        empty="No call in this view has the AI's verdicts yet. Phone calls are analysed when they end, test calls from their page."
      />
    </ChartGroup>
  );
}

function RateTable({
  title,
  note,
  rows,
  empty,
}: {
  title: string;
  note: string;
  rows: { key: string; label: string; passed: number; of: number }[];
  empty: string;
}) {
  return (
    <ChartPanel
      title={title}
      description={note}
      empty={!rows.length && empty}
      flush
    >
      <Table>
        <caption className="sr-only">{title}: pass rate per check</caption>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead scope="col" className="px-4">
              Check
            </TableHead>
            <TableHead scope="col" className="w-48 text-right">
              Passed
            </TableHead>
            <TableHead scope="col" className="px-4 text-right">
              Of calls
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => (
            <TableRow key={r.key}>
              <th
                scope="row"
                className="px-4 py-2.5 text-left font-normal whitespace-normal"
              >
                {r.label}
              </th>
              <TableCell>
                <div className="flex items-center justify-end gap-2">
                  {/* the percentage beside it carries the figure */}
                  <span
                    aria-hidden
                    className="hidden h-1.5 w-20 overflow-hidden rounded-full bg-muted sm:block"
                  >
                    <span
                      className="block h-full rounded-full bg-chart-1"
                      style={{ width: `${(r.passed / r.of) * 100}%` }}
                    />
                  </span>
                  <span className="w-12 text-right tabular-nums">
                    {formatPercent(r.passed / r.of)}
                  </span>
                </div>
              </TableCell>
              <TableCell className="px-4 text-right whitespace-nowrap text-muted-foreground tabular-nums">
                {r.passed} of {r.of}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </ChartPanel>
  );
}

/** The engineers' figures, folded away: speed per caller turn, tools and failures. */
export function Technical({ stats }: { stats: Stats }) {
  const { signals } = stats;
  const calls = (n: number) => `${n} call${n === 1 ? "" : "s"}`;
  const rows = [
    ["Speech to text, final", stats.latency.sttFinal],
    ["AI provider first output, plain turns", stats.latency.providerTtftPlain],
    ["AI provider first output, tool turns", stats.latency.providerTtftTool],
    ["Tool execution wait", stats.latency.toolDuration],
    ["Speech, first audio", stats.latency.ttsFirstByte],
    ["Total, until the caller hears the reply", stats.latency.firstAudio],
  ] as const;
  return (
    <details className="group border-t pt-6">
      <summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 rounded-sm px-1 font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden">
        <ChevronRightIcon
          aria-hidden
          className="size-4 text-muted-foreground transition-transform group-open:rotate-90 motion-reduce:transition-none"
        />
        Technical details
        <span className="font-normal text-xs text-muted-foreground">
          · latency, tools and failures
        </span>
      </summary>
      <div className="mt-4 grid gap-4">
        <ChartPanel
          title="Latency per caller turn"
          description={`Voice calls only: pipeline stages are timed from when the caller stopped speaking; provider TTFT is from each AI request to its first content or tool delta. Tool execution wait is shown separately from plain-turn provider latency (${stats.turns} turn${stats.turns === 1 ? "" : "s"}). P50 is typical; P95 is the slow end.`}
          empty={false}
          flush
        >
          <Table>
            <caption className="sr-only">Latency per caller turn</caption>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead scope="col" className="px-4">
                  Measure
                </TableHead>
                <TableHead scope="col" className="text-right">
                  P50
                </TableHead>
                <TableHead scope="col" className="px-4 text-right">
                  P95
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map(([label, p]) => (
                <TableRow key={label}>
                  <th
                    scope="row"
                    className="px-4 py-2.5 text-left font-normal whitespace-normal"
                  >
                    {label}
                  </th>
                  <TableCell className="text-right font-mono text-xs tabular-nums">
                    {formatMs(p?.p50 ?? null)}
                  </TableCell>
                  <TableCell className="px-4 text-right font-mono text-xs tabular-nums">
                    {formatMs(p?.p95 ?? null)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </ChartPanel>
        <MetricStrip
          title="Reliability"
          description="Tool runs, first-audio speed and failures over these calls."
          className="xl:grid-cols-5"
          metrics={[
            {
              label: "Tool turns",
              value: stats.toolTurns,
              note: `Of ${stats.turns} caller turn${stats.turns === 1 ? "" : "s"}`,
            },
            {
              label: "First audio on target",
              value: formatPercent(stats.firstAudioOnTarget),
              note: `Turns heard within ${FIRST_AUDIO_TARGET_MS / 1000} s`,
            },
            {
              label: "Tool success",
              value: formatPercent(stats.toolSuccessRate),
              note: `Of ${stats.toolRuns} tool run${stats.toolRuns === 1 ? "" : "s"}`,
            },
            {
              label: "Failed calls",
              value: formatPercent(stats.failedRate),
              note: `${stats.failed} of the finished calls`,
            },
            {
              label: "Ended by the time limit",
              value: signals.timeLimit,
              note: "Calls cut off at their limit",
            },
          ]}
          footer="Not recorded yet: barge-ins (the voice service doesn't report interruptions), speech-to-text and voice failure rates, and phone line failures (no phone calling yet)."
        />
        <MetricStrip
          title="Conversation signals"
          description="Where callers and the agent struggled to understand each other."
          metrics={[
            {
              label: "Repeat requests",
              value: signals.clarifications,
              note: `The agent asked callers to repeat, in ${calls(signals.clarificationCalls)}`,
            },
            {
              label: "Couldn't make out the caller",
              value: signals.notUnderstoodCalls,
              note: "Calls where the agent gave up asking",
            },
            {
              label: "Handoffs asked for",
              value: signals.handoffRequested,
              note: `${calls(signals.handoffSucceeded)} transferred, ${signals.handoffFailed} failed`,
            },
          ]}
        />
      </div>
    </details>
  );
}

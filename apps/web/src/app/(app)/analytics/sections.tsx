import { Section } from "@/components/section";
import { StatTiles } from "@/components/stat-tiles";
import { formatMs, formatPercent, languageName } from "@/lib/format";
import { CHECKS, FOLLOW_UPS_LABEL, RUBRIC } from "@/lib/quality";
import {
  type callAnalytics,
  FIRST_AUDIO_TARGET_MS,
} from "@/server/calls/analytics";
import { type CallFilters, callsHref, OUTCOMES } from "@/server/calls/filters";

import { BarList, ChartPanel, Columns, Heatmap, Numbers } from "./charts";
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
    <Section
      title="Call quality"
      description="For each check, how many of the calls it applied to passed. Calls a check didn't apply to aren't counted."
    >
      <RateTable
        title="Measured from the call"
        rows={measured.map((r) => ({ ...r, label: CHECKS[r.key] }))}
        empty="No check applied to these calls yet."
      />
      <RateTable
        title="Judged by AI"
        note={
          judgedCalls
            ? `The AI's reading of ${judgedCalls} analysed call${judgedCalls === 1 ? "" : "s"}; it can be wrong.`
            : undefined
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
    </Section>
  );
}

function RateTable({
  title,
  note,
  rows,
  empty,
}: {
  title: string;
  note?: string;
  rows: { key: string; label: string; passed: number; of: number }[];
  empty: string;
}) {
  return (
    <div className="grid gap-3">
      <h3 className="font-medium">{title}</h3>
      {note && <p className="text-muted-foreground">{note}</p>}
      {rows.length ? (
        <div className="overflow-x-auto rounded-xl border bg-card">
          <table className="w-full">
            <caption className="sr-only">{title}: pass rate per check</caption>
            <thead>
              <tr className="border-b">
                <th scope="col" className="p-3 text-left font-medium">
                  Check
                </th>
                <th scope="col" className="p-3 text-right font-medium">
                  Passed
                </th>
                <th scope="col" className="p-3 text-right font-medium">
                  Of calls
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key} className="border-b last:border-b-0">
                  <th scope="row" className="p-3 text-left font-normal">
                    {r.label}
                  </th>
                  <td className="p-3 text-right tabular-nums">
                    {formatPercent(r.passed / r.of)}
                  </td>
                  <td className="p-3 text-right tabular-nums">
                    {r.passed} of {r.of}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-muted-foreground">{empty}</p>
      )}
    </div>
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
    <details className="border-t pt-8">
      <summary className="w-fit cursor-pointer rounded-sm font-semibold">
        Technical details
      </summary>
      <div className="mt-5 grid gap-5">
        <p className="text-muted-foreground">
          Voice calls only: pipeline stages are timed from when the caller
          stopped speaking; provider TTFT is from each AI request to its first
          content or tool delta. Tool execution wait is shown separately from
          plain-turn provider latency ({stats.turns} turn
          {stats.turns === 1 ? "" : "s"}). P50 is typical; P95 is the slow end.
        </p>
        <div className="overflow-x-auto rounded-xl border bg-card">
          <table className="w-full">
            <caption className="sr-only">Latency per caller turn</caption>
            <thead>
              <tr className="border-b">
                <th scope="col" className="p-3 text-left font-medium">
                  Measure
                </th>
                <th scope="col" className="p-3 text-right font-medium">
                  P50
                </th>
                <th scope="col" className="p-3 text-right font-medium">
                  P95
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map(([label, p]) => (
                <tr key={label} className="border-b last:border-b-0">
                  <th scope="row" className="p-3 text-left font-normal">
                    {label}
                  </th>
                  <td className="p-3 text-right tabular-nums">
                    {formatMs(p?.p50 ?? null)}
                  </td>
                  <td className="p-3 text-right tabular-nums">
                    {formatMs(p?.p95 ?? null)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <StatTiles
          tiles={[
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
        />
        <StatTiles
          tiles={[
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
        <p className="text-muted-foreground">
          Not recorded yet: barge-ins (the voice service doesn&apos;t report
          interruptions), speech-to-text and voice failure rates, and phone line
          failures (no phone calling yet).
        </p>
      </div>
    </details>
  );
}

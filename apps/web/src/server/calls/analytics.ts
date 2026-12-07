import type { AgentSpec } from "@voice/agent-config";
import { eq, inArray, sql } from "drizzle-orm";

import {
  agents,
  agentVersions,
  callAnalyses,
  callCommitments,
  type CallStatus,
  type CommitmentStatus,
  calls,
  type TurnLatency,
} from "@/db/schema";
import type { CallEvent, CallOutcome } from "@/lib/call-events";
import {
  CHECKS,
  followUpCheck,
  measuredChecks,
  RUBRIC,
  type RubricItem,
  type RubricVerdict,
  type Verdict,
} from "@/lib/quality";
import {
  type CallFilters,
  callsWhere,
  DAY_MS,
  DURATIONS,
  durationOf,
  localTime,
  type Outcome,
  outcomeOf,
  periodStart,
} from "@/server/calls/filters";
import { type OrgScope, withOrg } from "@/server/tenancy";

// Analytics (the brief's list): summed from the period's calls on every view, never stored (SPEC-platform.md),
// always inside the caller's workspace (withOrg + row-level security).

export const FIRST_AUDIO_TARGET_MS = 1000; // the goal: the caller hears the reply begin within a second

type Step = { id: string; name: string; kind: string };
export type CallRow = {
  agentId: string;
  agent: string;
  versionId: string;
  status: CallStatus;
  outcome: CallOutcome | null;
  startedAt: Date;
  endedAt: Date | null;
  language: string | null;
  heard: boolean; // the caller said (or typed) something
  latency: TurnLatency[] | null;
  tools: boolean[] | null; // each tool run's ok
  steps: Step[] | null; // the steps the call went through, in order
  signals: CallEvent[] | null; // the events the quality checks and technical counts read (SIGNALS)
  evaluation: RubricVerdict[] | null; // the AI's verdicts, if the call was analysed
  followUps: CommitmentStatus[] | null; // its promises' statuses
};

/** The event types read for quality and the technical counts: never what was said. */
const SIGNALS = [
  "clarification",
  "not_understood",
  "handoff_requested",
  "handoff_succeeded",
  "handoff_failed",
  "tool",
  "language",
  "language_error",
];
const SIGNALS_PATH = `$[*] ? (${SIGNALS.map((t) => `@.type == "${t}"`).join(" || ")})`;

/** The workspace's calls of the last `days` days, narrowed by the other filters, summed up. */
// shortcut: reads the period's calls and sums them here; move the sums into SQL (or materialize them) once a
// workspace has tens of thousands of calls.
export function callAnalytics(
  scope: OrgScope,
  filters: Pick<CallFilters, "agent" | "language" | "outcome"> & {
    days: number;
  },
  now = new Date(),
) {
  return withOrg(scope.organizationId, async (tx) => {
    const rows = await tx
      .select({
        agentId: calls.agentId,
        agent: agents.name,
        versionId: calls.versionId,
        status: calls.status,
        outcome: calls.outcome,
        startedAt: calls.startedAt,
        endedAt: calls.endedAt,
        language: calls.language,
        heard: sql<boolean>`coalesce(jsonb_path_exists(${calls.events}, '$[*] ? (@.type == "heard")'), false)`,
        latency: calls.latency,
        tools: sql<
          boolean[] | null
        >`jsonb_path_query_array(${calls.events}, '$[*] ? (@.type == "tool" && !exists(@.needs_confirmation)).ok')`,
        steps: sql<
          Step[] | null
        >`jsonb_path_query_array(${calls.events}, '$[*] ? (@.type == "step")')`,
        signals: sql<
          CallEvent[] | null
        >`jsonb_path_query_array(${calls.events}, ${SIGNALS_PATH}::jsonpath)`,
        evaluation: callAnalyses.evaluation,
        followUps: sql<
          CommitmentStatus[] | null
        >`(select array_agg(${callCommitments.status}) from ${callCommitments} where ${callCommitments.callId} = ${calls.id})`,
      })
      .from(calls)
      .innerJoin(agents, eq(agents.id, calls.agentId))
      .leftJoin(callAnalyses, eq(callAnalyses.callId, calls.id))
      .where(callsWhere(filters, now));
    const versionIds = [...new Set(rows.map((r) => r.versionId))];
    const specs = versionIds.length
      ? await tx
          .select({ id: agentVersions.id, spec: agentVersions.spec })
          .from(agentVersions)
          .where(inArray(agentVersions.id, versionIds))
      : [];
    return summarize(rows, new Map(specs.map((v) => [v.id, v.spec])), {
      start: periodStart(filters.days, now),
      days: filters.days,
    });
  });
}

const mean = (values: number[]) =>
  values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
const share = (part: number, whole: number) => (whole ? part / whole : null);

/** The median and the 95th percentile (nearest rank), or null with nothing to measure. */
export function percentiles(values: number[]) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p: number) => sorted[Math.ceil(p * sorted.length) - 1]!;
  return { p50: at(0.5), p95: at(0.95) };
}

/** Per check: how many calls passed of those it applied to (pass or fail); checks that never applied are left out. */
function passRates<K extends string>(
  keys: K[],
  verdicts: { key: K; verdict: Verdict }[],
) {
  return keys.flatMap((key) => {
    const mine = verdicts.filter((v) => v.key === key);
    const passed = mine.filter((v) => v.verdict === "pass").length;
    const of = mine.filter((v) => v.verdict !== "not_applicable").length;
    return of ? [{ key, passed, of }] : [];
  });
}

/** How many of `items` fall under each key, most first. */
function ranked<T>(items: T[], keyOf: (item: T) => string) {
  const counts = new Map<string, { item: T; calls: number }>();
  for (const item of items) {
    const entry = counts.get(keyOf(item)) ?? { item, calls: 0 };
    counts.set(keyOf(item), { item: entry.item, calls: entry.calls + 1 });
  }
  return [...counts.values()].sort((a, b) => b.calls - a.calls);
}

/**
 * The brief's metrics over these calls of the period from `start` (`days` long). Rates are of finished calls
 * (ended or failed); latency is of voice turns, in milliseconds after the caller stopped speaking. Days and hours
 * are India time. Null where there's nothing to measure.
 */
export function summarize(
  rows: CallRow[],
  specs: Map<string, AgentSpec | null>,
  period: { start: Date; days: number },
) {
  const finished = rows.filter((r) => r.status !== "in_progress");
  const seconds = finished.flatMap((r) =>
    r.endedAt ? [(r.endedAt.getTime() - r.startedAt.getTime()) / 1000] : [],
  );
  const turns = rows.flatMap((r) => r.latency ?? []);
  const firstAudio = turns.flatMap((t) => t.audio_out ?? []);
  const providerTtft = (turnType: "plain" | "tool") =>
    turns.flatMap((turn) =>
      turn.turn_type === turnType
        ? (turn.trace?.llm_requests.flatMap(
            (request) => request.provider_ttft ?? [],
          ) ?? [])
        : [],
    );
  const toolDuration = turns.flatMap(
    (turn) => turn.trace?.functions.flatMap((fn) => fn.duration ?? []) ?? [],
  );
  const tools = rows.flatMap((r) => r.tools ?? []);
  const intents = rows.flatMap((row) => {
    const intent = intentOf(row.steps, specs.get(row.versionId));
    return intent ? [{ agent: row.agent, intent }] : [];
  });
  const day = (date: Date) => localTime(date).toISOString().slice(0, 10);
  const perDay = new Map(
    Array.from({ length: period.days }, (_, i) => [
      day(new Date(period.start.getTime() + i * DAY_MS)),
      0,
    ]),
  );
  const byHour = Array.from({ length: 7 }, () => Array<number>(24).fill(0)); // [weekday from Monday][hour]
  for (const row of rows) {
    const local = localTime(row.startedAt);
    const key = day(row.startedAt);
    if (perDay.has(key)) perDay.set(key, perDay.get(key)! + 1);
    byHour[(local.getUTCDay() + 6) % 7]![local.getUTCHours()]! += 1;
  }
  const outcomes = rows.map(outcomeOf);
  const failed = outcomes.filter((o) => o === "failed").length;
  const callsWith = (type: CallEvent["type"]) =>
    rows.filter((r) => r.signals?.some((e) => e.type === type)).length;
  // Finished calls only: an unfinished call's checks would count what hasn't happened yet.
  const measured = finished.flatMap((r) =>
    measuredChecks({ ...r, events: r.signals ?? [] }).map((m) => ({
      key: m.check,
      verdict: m.verdict,
    })),
  );
  // The AI's verdicts, and the promises it found as the team marked them (no promises: nothing to count).
  const judged = rows.flatMap((r) => {
    const followUps = followUpCheck(r.followUps ?? [], true);
    return [
      ...(r.evaluation ?? []).map((j) => ({
        key: j.item as RubricItem | "follow_ups",
        verdict: j.verdict,
      })),
      ...(followUps
        ? [{ key: "follow_ups" as const, verdict: followUps.verdict }]
        : []),
    ];
  });
  return {
    calls: rows.length,
    connected: rows.filter((r) => r.heard).length,
    successful: outcomes.filter((o) => o === "ended").length,
    failed,
    failedRate: share(failed, finished.length),
    totalSeconds: seconds.reduce((a, b) => a + b, 0),
    averageSeconds: mean(seconds),
    // Reached the flow's end or a person; cut off by the time limit isn't completing.
    completionRate: share(
      finished.filter((r) => r.outcome === "ended" || r.outcome === "handoff")
        .length,
      finished.length,
    ),
    toolRuns: tools.length,
    toolSuccessRate: share(tools.filter(Boolean).length, tools.length),
    turns: turns.length,
    toolTurns: turns.filter((turn) => turn.turn_type === "tool").length,
    firstAudioOnTarget: share(
      firstAudio.filter((ms) => ms < FIRST_AUDIO_TARGET_MS).length,
      firstAudio.length,
    ),
    latency: {
      sttFinal: percentiles(turns.map((t) => t.stt_final)),
      providerTtftPlain: percentiles(providerTtft("plain")),
      providerTtftTool: percentiles(providerTtft("tool")),
      toolDuration: percentiles(toolDuration),
      ttsFirstByte: percentiles(turns.flatMap((t) => t.tts_first_byte ?? [])),
      firstAudio: percentiles(firstAudio),
    },
    // Counted from the calls' events; interruptions aren't reported by the runtime, so there's no barge-in count.
    signals: {
      clarifications: rows.reduce(
        (n, r) =>
          n +
          (r.signals?.filter((e) => e.type === "clarification").length ?? 0),
        0,
      ),
      clarificationCalls: callsWith("clarification"),
      notUnderstoodCalls: callsWith("not_understood"),
      handoffRequested: callsWith("handoff_requested"),
      handoffSucceeded: callsWith("handoff_succeeded"),
      handoffFailed: callsWith("handoff_failed"),
      timeLimit: finished.filter((r) => r.outcome === "time_limit").length,
    },
    quality: {
      measured: passRates(
        Object.keys(CHECKS) as (keyof typeof CHECKS)[],
        measured,
      ),
      judged: passRates(
        [...(Object.keys(RUBRIC) as RubricItem[]), "follow_ups" as const],
        judged,
      ),
      judgedCalls: rows.filter((r) => r.evaluation?.length).length,
    },
    perDay: [...perDay].map(([date, calls]) => ({ date, calls })),
    byHour,
    outcomes: ranked(outcomes, (o) => o).map(({ item, calls }) => ({
      outcome: item as Outcome,
      calls,
    })),
    durations: DURATIONS.map((d) => ({
      ...d,
      calls: seconds.filter((s) => durationOf(s) === d.key).length,
    })),
    languages: ranked(rows, (r) => r.language ?? "none").map(
      ({ item, calls }) => ({
        language: item.language,
        calls,
      }),
    ),
    agents: ranked(rows, (r) => r.agentId).map(({ item, calls }) => ({
      agentId: item.agentId,
      agent: item.agent,
      calls,
      successful: rows.filter(
        (r) => r.agentId === item.agentId && outcomeOf(r) === "ended",
      ).length,
    })),
    intents: ranked(
      intents,
      (i) => `${i.agent}
${i.intent}`,
    ).map(({ item, calls }) => ({ ...item, calls })),
  };
}

/**
 * What the caller wanted: the branch the call took after its first intent step, named by that branch's
 * condition in the agent's design (or the next step's name). Undefined if it never got that far.
 */
function intentOf(steps: Step[] | null, spec: AgentSpec | null | undefined) {
  const at = steps?.findIndex((s) => s.kind === "intent_classification") ?? -1;
  const [step, next] = steps?.slice(at, at + 2) ?? [];
  if (at < 0 || !step || !next) return undefined;
  const branch = spec?.workflow.edges.find(
    (e) => e.source === step.id && e.target === next.id && e.kind === "branch",
  );
  return branch?.condition ?? next.name;
}

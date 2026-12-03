import { ArrowLeftIcon, MessagesSquareIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";

import {
  Activity,
  HandoffDetails,
} from "@/app/(app)/agents/[id]/test/activity";
import { FollowUpItem } from "@/app/(app)/follow-ups/follow-up-item";
import { AnalyseButton } from "@/app/(app)/improvements/analyse-button";
import { ButtonLink } from "@/components/button-link";
import { PageBody, PageHeader } from "@/components/page";
import { Section } from "@/components/section";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import type { TurnLatency } from "@/db/schema";
import type { CallEvent } from "@/lib/call-events";
import { formatDateTime, formatDuration, languageName } from "@/lib/format";
import { ISSUE_KINDS, NOTHING_AUTOMATIC } from "@/lib/improvements";
import { followUpCheck, measuredChecks } from "@/lib/quality";
import { callKind, callResult, getCall } from "@/server/calls/calls";
import { outcomeOf } from "@/server/calls/filters";
import { ExecutionHistory } from "@/app/(app)/integrations/[id]/execution-history";
import { listExecutions } from "@/server/integrations/history";
import { analysing, getAnalysis } from "@/server/improvements/analysis";
import {
  listCommitments,
  workspaceMembers,
} from "@/server/improvements/commitments";
import { requireOrg } from "@/server/tenancy";

import { OUTCOME_BADGE } from "../outcome-tone";
import { CallQuality } from "./call-quality";

// One call as the voice runtime reported it: who and what, the summary, the AI's review and the agent's promises,
// everything that happened in order, and each caller turn's latency.

export const metadata: Metadata = { title: "Call" };

function latencySummary(turn: TurnLatency) {
  return [
    `transcript ${turn.stt_final}`,
    turn.llm_first_token !== null && `reply begins ${turn.llm_first_token}`,
    turn.tts_first_byte !== null && `voice begins ${turn.tts_first_byte}`,
    turn.audio_out !== null && `caller hears it ${turn.audio_out}`,
  ]
    .filter((metric): metric is string => Boolean(metric))
    .join(" · ");
}

function latencyTrace(turn: TurnLatency) {
  if (!turn.trace) return [];
  const trace: string[] = [];
  if (turn.trace.vad_stop !== null)
    trace.push(`VAD stop ${turn.trace.vad_stop}`);
  if (turn.trace.stt_partial !== null)
    trace.push(`STT partial ${turn.trace.stt_partial}`);
  trace.push(`STT final ${turn.trace.stt_final}`);
  if (turn.trace.turn_complete !== null)
    trace.push(`turn complete ${turn.trace.turn_complete}`);
  if (turn.trace.user_turn_end !== null)
    trace.push(`turn released ${turn.trace.user_turn_end}`);
  turn.trace.llm_requests.forEach((request, requestIndex) => {
    const number = requestIndex + 1;
    trace.push(`LLM ${number} start ${request.start}`);
    if (request.first_output !== null && request.first_output !== undefined)
      trace.push(`LLM ${number} first output ${request.first_output}`);
    if (request.provider_ttft != null)
      trace.push(`LLM ${number} provider TTFT ${request.provider_ttft}`);
    if (request.first_token !== null)
      trace.push(`LLM ${number} first token ${request.first_token}`);
    if (request.ttft !== null) trace.push(`LLM ${number} TTFT ${request.ttft}`);
  });
  turn.trace.functions.forEach((fn) => {
    trace.push(`${fn.name} start ${fn.start}`);
    if (fn.end !== null) trace.push(`${fn.name} end ${fn.end}`);
    if (fn.duration !== null) trace.push(`${fn.name} tool wait ${fn.duration}`);
  });
  if (turn.trace.tts_first_byte !== null)
    trace.push(`trace voice begins ${turn.trace.tts_first_byte}`);
  if (turn.trace.audio_out !== null)
    trace.push(`trace caller hears it ${turn.trace.audio_out}`);
  return trace;
}

export default function CallPage({ params }: PageProps<"/calls/[id]">) {
  return (
    <Suspense
      fallback={
        <div
          role="status"
          aria-busy="true"
          aria-label="Loading the call"
          className="mx-auto flex min-w-0 w-full max-w-5xl flex-col gap-5 p-4 md:p-6"
        >
          <Skeleton className="h-9 w-72 max-w-full" />
          <Skeleton className="h-44 rounded-xl" />
          <Skeleton className="h-64 rounded-xl" />
        </div>
      }
    >
      <Call params={params} />
    </Suspense>
  );
}

export async function Call({
  params,
}: Pick<PageProps<"/calls/[id]">, "params">) {
  const { id } = await params;
  const parsed = z.uuid().safeParse(id);
  if (!parsed.success) notFound();
  const scope = await requireOrg();
  const call = await getCall(scope, parsed.data);
  if (!call) notFound();
  const [analysis, promises, members, actions] = await Promise.all([
    getAnalysis(scope, call.id),
    listCommitments(scope, { callId: call.id }),
    workspaceMembers(scope),
    listExecutions(scope, { callId: call.id }),
  ]);
  const analysable =
    call.status === "ended" &&
    Boolean(call.events?.some((e) => e.type === "heard"));
  const saved = Object.entries(call.collected ?? {});
  const handoff = call.events?.findLast(
    (e): e is Extract<CallEvent, { type: "handoff_requested" }> =>
      e.type === "handoff_requested",
  );
  const transfer = call.events?.findLast(
    (e) => e.type === "handoff_succeeded" || e.type === "handoff_failed",
  )?.type;

  return (
    <>
      <PageHeader
        title={`${call.agent} · call`}
        icon={MessagesSquareIcon}
        description={`${callKind(call)} · ${formatDateTime(call.startedAt)}`}
      >
        <Badge variant={OUTCOME_BADGE[outcomeOf(call)]}>
          {callResult(call)}
        </Badge>
        <ButtonLink href="/calls" variant="outline" size="sm">
          <ArrowLeftIcon data-icon="inline-start" aria-hidden />
          All calls
        </ButtonLink>
      </PageHeader>
      <PageBody>
        <div className="mx-auto flex min-w-0 w-full max-w-5xl flex-col gap-5 pb-16">
          <Section
            title="Call evidence"
            description="The metadata reported for this call."
          >
            <dl className="grid min-w-0 grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2 md:grid-cols-2">
              <div className="min-w-0">
                <dt className="text-xs font-medium text-muted-foreground">
                  Agent
                </dt>
                <dd className="mt-1 min-w-0 text-sm wrap-break-word">
                  <Link
                    href={`/agents/${call.agentId}`}
                    className="font-medium text-primary underline underline-offset-4"
                  >
                    {call.agent}
                  </Link>
                  <span className="text-muted-foreground">
                    , version {call.version}
                  </span>
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-xs font-medium text-muted-foreground">
                  Kind
                </dt>
                <dd className="mt-1 min-w-0 text-sm wrap-break-word">
                  {callKind(call)}
                  {call.user && (
                    <span className="text-muted-foreground">
                      {`, by ${call.user}`}
                    </span>
                  )}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-xs font-medium text-muted-foreground">
                  Result
                </dt>
                <dd
                  className={`mt-1 min-w-0 text-sm wrap-break-word ${
                    call.status === "failed" ? "text-destructive" : ""
                  }`}
                >
                  {callResult(call)}
                  {call.failureReason && `: ${call.failureReason}`}
                </dd>
              </div>
              {call.endedAt && (
                <div className="min-w-0">
                  <dt className="text-xs font-medium text-muted-foreground">
                    Length
                  </dt>
                  <dd className="mt-1 min-w-0 text-sm tabular-nums">
                    {formatDuration(call.startedAt, call.endedAt)}
                  </dd>
                </div>
              )}
              {call.language && (
                <div className="min-w-0">
                  <dt className="text-xs font-medium text-muted-foreground">
                    Language
                  </dt>
                  <dd className="mt-1 min-w-0 text-sm">
                    {languageName(call.language)}
                  </dd>
                </div>
              )}
              <div className="min-w-0">
                <dt className="text-xs font-medium text-muted-foreground">
                  Saved
                </dt>
                <dd className="mt-1 min-w-0 text-sm wrap-break-word">
                  {saved.length
                    ? saved
                        .map(([field, value]) => `${field}: ${String(value)}`)
                        .join(" · ")
                    : "Nothing"}
                </dd>
              </div>
            </dl>
          </Section>

          {call.summary && (
            <Section title="Summary" description="Written after the call.">
              <p className="min-w-0 text-sm leading-6 wrap-break-word">
                {call.summary}
              </p>
            </Section>
          )}

          {handoff && (
            <Section
              title="Handoff"
              description="The summary the person taking over was handed."
            >
              <div className="grid min-w-0 gap-3 rounded-lg border bg-muted/20 p-3">
                <p
                  className={
                    transfer === "handoff_failed"
                      ? "text-sm text-destructive"
                      : "text-sm"
                  }
                >
                  {transfer === "handoff_succeeded"
                    ? "The call was transferred."
                    : transfer === "handoff_failed"
                      ? "The transfer didn't go through; the caller was offered the fallback."
                      : "No result was recorded for the transfer."}
                </p>
                <HandoffDetails summary={handoff.summary} />
              </div>
            </Section>
          )}

          {(analysis || analysable) && (
            <Section
              title="Review"
              description="What the AI found the agent could do better on this call. Patterns across calls become recommendations on the Improvements page."
            >
              {analysis?.status === "done" && analysis.result ? (
                <div className="grid min-w-0 gap-3">
                  <p className="min-w-0 text-sm leading-6 wrap-break-word">
                    {analysis.result.outcome_note}
                  </p>
                  {analysis.result.issues.length ? (
                    <ul className="grid min-w-0 gap-2">
                      {analysis.result.issues.map((issue, i) => (
                        <li
                          key={i}
                          className="min-w-0 rounded-lg border bg-muted/10 px-3 py-2.5 text-sm leading-5 wrap-break-word"
                        >
                          <span className="font-medium">
                            {ISSUE_KINDS[issue.kind]}
                            {issue.step_id && ` (step ${issue.step_id})`}:
                          </span>{" "}
                          {issue.detail}
                          {issue.quote && (
                            <span className="text-muted-foreground">
                              {" "}
                              “{issue.quote}”
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="rounded-lg border border-dashed px-3 py-2 text-sm text-muted-foreground">
                      No problems found.
                    </p>
                  )}
                </div>
              ) : analysis && analysing(analysis) ? (
                <p
                  role="status"
                  className="rounded-lg border bg-muted/20 px-3 py-2 text-sm text-muted-foreground"
                >
                  Being analysed…
                </p>
              ) : (
                <div className="flex min-w-0 flex-col gap-3">
                  {analysis?.status === "failed" && (
                    <p
                      role="status"
                      className="rounded-lg border border-destructive/25 bg-destructive-soft px-3 py-2 text-sm text-destructive"
                    >
                      The analysis failed: {analysis.error}
                    </p>
                  )}
                  <AnalyseButton
                    callId={call.id}
                    label={analysis ? "Try again" : "Analyse"}
                  />
                </div>
              )}
            </Section>
          )}

          {actions.length > 0 && (
            <Section
              title="Integration actions"
              description="Actions the agent ran through integrations during this call."
            >
              <ExecutionHistory rows={actions} />
            </Section>
          )}

          <CallQuality
            measured={measuredChecks({
              status: call.status,
              outcome: call.outcome,
              heard: Boolean(call.events?.some((e) => e.type === "heard")),
              events: call.events ?? [],
            })}
            followUps={followUpCheck(
              promises.map((p) => p.commitment.status),
              analysis?.status === "done",
            )}
            judged={analysis?.status === "done" ? analysis.evaluation : null}
            judgedNote={
              analysis?.status !== "done"
                ? analysable || analysis
                  ? "Not judged yet: the AI judges a call when it's analysed (see Review)."
                  : "Not judged: only calls that ended with the caller speaking are analysed."
                : analysis.evaluation
                  ? "The AI gave no verdicts for this call."
                  : "Not judged: this call was analysed before these checks existed."
            }
          />

          {promises.length > 0 && (
            <Section title="Follow-ups" description={NOTHING_AUTOMATIC}>
              <ul
                aria-label="Call follow-ups"
                className="min-w-0 divide-y overflow-hidden rounded-xl border bg-card"
              >
                {promises.map((row) => (
                  <FollowUpItem
                    key={row.commitment.id}
                    row={row}
                    members={members}
                  />
                ))}
              </ul>
            </Section>
          )}

          <Section
            title="What happened"
            description="What each side said, with the agent's steps, tool runs and searches, in order."
          >
            {call.events?.length ? (
              <ol
                aria-label="Call transcript"
                className="flex min-w-0 flex-col gap-2"
              >
                {call.events.map((event, i) => (
                  <li
                    key={i}
                    data-event-type={event.type}
                    className="min-w-0 wrap-break-word"
                  >
                    <Happened event={event} />
                  </li>
                ))}
              </ol>
            ) : (
              <p className="text-muted-foreground">
                {call.status === "in_progress"
                  ? "The call hasn't reported its end yet."
                  : "Nothing was said."}
              </p>
            )}
          </Section>

          {call.latency && call.latency.length > 0 && (
            <Section
              title="Latency"
              description="Each caller turn, in milliseconds after the caller stopped speaking."
            >
              <ol aria-label="Call latency" className="grid min-w-0 gap-2">
                {call.latency.map((turn, i) => {
                  const top = latencySummary(turn);
                  const trace = latencyTrace(turn);
                  return (
                    <li
                      key={i}
                      data-turn={i + 1}
                      className="min-w-0 overflow-hidden rounded-lg border bg-card"
                    >
                      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 border-b bg-muted/20 px-3 py-2">
                        <span className="font-medium">Turn {i + 1}:</span>
                        {turn.turn_type && (
                          <span className="text-xs text-muted-foreground">
                            ({turn.turn_type})
                          </span>
                        )}
                      </div>
                      <p className="min-w-0 px-3 py-3 text-sm leading-5 wrap-break-word tabular-nums">
                        {top}
                      </p>
                      {trace.length > 0 && (
                        <div className="min-w-0 border-t px-3 py-3">
                          <p className="mb-1 text-xs font-medium text-muted-foreground">
                            Trace
                          </p>
                          <p className="min-w-0 text-xs leading-5 wrap-break-word tabular-nums text-muted-foreground">
                            {trace.join(" · ")}
                          </p>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ol>
            </Section>
          )}
        </div>
      </PageBody>
    </>
  );
}

export function Happened({ event }: { event: CallEvent }) {
  switch (event.type) {
    case "heard":
    case "said":
      return (
        <div
          className={
            event.type === "heard"
              ? "mr-auto max-w-full rounded-lg bg-muted px-3 py-2 sm:max-w-[88%]"
              : "ml-auto max-w-full rounded-lg border bg-card px-3 py-2 sm:max-w-[88%]"
          }
        >
          <span className="block text-xs font-medium text-muted-foreground">
            {event.type === "heard" ? "Caller" : "Agent"}:
          </span>
          <p className="mt-1 min-w-0 text-sm leading-5 wrap-break-word">
            {event.text}
          </p>
        </div>
      );
    case "step":
      return (
        <p className="min-w-0 rounded-lg border bg-muted/20 px-3 py-2 text-xs leading-5 text-muted-foreground wrap-break-word">
          <span className="font-medium">Step:</span> {event.name}
        </p>
      );
    case "collected":
      return (
        <p className="min-w-0 rounded-lg border bg-muted/20 px-3 py-2 text-xs leading-5 text-muted-foreground wrap-break-word">
          Saved{" "}
          {Object.entries(event.fields)
            .map(([field, value]) => `${field}: ${String(value)}`)
            .join(" · ")}
        </p>
      );
    default:
      return (
        <div className="min-w-0 rounded-lg border bg-muted/20 px-3 py-2 text-xs leading-5 wrap-break-word">
          <Activity event={event} />
        </div>
      );
  }
}

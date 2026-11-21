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
import type { CallEvent } from "@/lib/call-events";
import { formatDateTime, formatDuration, languageName } from "@/lib/format";
import { ISSUE_KINDS, NOTHING_AUTOMATIC } from "@/lib/improvements";
import { followUpCheck, measuredChecks } from "@/lib/quality";
import { callKind, callResult, getCall } from "@/server/calls/calls";
import { outcomeOf } from "@/server/calls/filters";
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

export default function CallPage({ params }: PageProps<"/calls/[id]">) {
  return (
    <Suspense
      fallback={
        <Skeleton
          role="status"
          aria-label="Loading the call"
          className="m-4 h-96 max-w-3xl rounded-xl md:m-6"
        />
      }
    >
      <Call params={params} />
    </Suspense>
  );
}

async function Call({ params }: Pick<PageProps<"/calls/[id]">, "params">) {
  const { id } = await params;
  const parsed = z.uuid().safeParse(id);
  if (!parsed.success) notFound();
  const scope = await requireOrg();
  const call = await getCall(scope, parsed.data);
  if (!call) notFound();
  const [analysis, promises, members] = await Promise.all([
    getAnalysis(scope, call.id),
    listCommitments(scope, { callId: call.id }),
    workspaceMembers(scope),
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
        <div className="flex max-w-3xl flex-col gap-6">
          <Section title="Call" description={formatDateTime(call.startedAt)}>
            <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2">
              <dt className="text-muted-foreground">Agent</dt>
              <dd className="min-w-0">
                <Link
                  href={`/agents/${call.agentId}`}
                  className="underline underline-offset-4"
                >
                  {call.agent}
                </Link>
                , version {call.version}
              </dd>
              <dt className="text-muted-foreground">Kind</dt>
              <dd>
                {callKind(call)}
                {call.user && `, by ${call.user}`}
              </dd>
              <dt className="text-muted-foreground">Result</dt>
              <dd
                className={call.status === "failed" ? "text-destructive" : ""}
              >
                {callResult(call)}
                {call.failureReason && `: ${call.failureReason}`}
              </dd>
              {call.endedAt && (
                <>
                  <dt className="text-muted-foreground">Length</dt>
                  <dd>{formatDuration(call.startedAt, call.endedAt)}</dd>
                </>
              )}
              {call.language && (
                <>
                  <dt className="text-muted-foreground">Language</dt>
                  <dd>{languageName(call.language)}</dd>
                </>
              )}
              <dt className="text-muted-foreground">Saved</dt>
              <dd className="min-w-0 wrap-break-word">
                {saved.length
                  ? saved
                      .map(([field, value]) => `${field}: ${String(value)}`)
                      .join(" · ")
                  : "Nothing"}
              </dd>
            </dl>
          </Section>

          {call.summary && (
            <Section title="Summary" description="Written after the call.">
              <p>{call.summary}</p>
            </Section>
          )}

          {handoff && (
            <Section
              title="Handoff"
              description="The summary the person taking over was handed."
            >
              <p
                className={
                  transfer === "handoff_failed" ? "text-destructive" : undefined
                }
              >
                {transfer === "handoff_succeeded"
                  ? "The call was transferred."
                  : transfer === "handoff_failed"
                    ? "The transfer didn't go through; the caller was offered the fallback."
                    : "No result was recorded for the transfer."}
              </p>
              <HandoffDetails summary={handoff.summary} />
            </Section>
          )}

          {(analysis || analysable) && (
            <Section
              title="Review"
              description="What the AI found the agent could do better on this call. Patterns across calls become recommendations on the Improvements page."
            >
              {analysis?.status === "done" && analysis.result ? (
                <div className="flex flex-col gap-3">
                  <p>{analysis.result.outcome_note}</p>
                  {analysis.result.issues.length ? (
                    <ul className="flex flex-col gap-2">
                      {analysis.result.issues.map((issue, i) => (
                        <li key={i} className="wrap-break-word">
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
                    <p className="text-muted-foreground">No problems found.</p>
                  )}
                </div>
              ) : analysis && analysing(analysis) ? (
                <p className="text-muted-foreground">Being analysed…</p>
              ) : (
                <div className="flex flex-col gap-3">
                  {analysis?.status === "failed" && (
                    <p className="text-destructive">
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
              <ul className="divide-y rounded-xl border bg-card">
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
              <ol className="flex flex-col gap-2">
                {call.events.map((event, i) => (
                  <li key={i} className="wrap-break-word">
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
              <ol className="flex flex-col gap-1">
                {call.latency.map((turn, i) => (
                  <li key={i}>
                    <span className="font-medium">Turn {i + 1}:</span>{" "}
                    {turn.turn_type && (
                      <span className="text-muted-foreground">
                        ({turn.turn_type}){" "}
                      </span>
                    )}
                    {[
                      `transcript ${turn.stt_final}`,
                      turn.llm_first_token !== null &&
                        `reply begins ${turn.llm_first_token}`,
                      turn.tts_first_byte !== null &&
                        `voice begins ${turn.tts_first_byte}`,
                      turn.audio_out !== null &&
                        `caller hears it ${turn.audio_out}`,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                    {turn.trace && (
                      <span className="block text-sm text-muted-foreground">
                        {[
                          turn.trace.turn_complete !== null &&
                            `turn complete ${turn.trace.turn_complete}`,
                          turn.trace.user_turn_end !== null &&
                            `turn released ${turn.trace.user_turn_end}`,
                          ...turn.trace.llm_requests.map(
                            (request, requestIndex) =>
                              request.provider_ttft != null &&
                              `LLM ${requestIndex + 1} provider TTFT ${request.provider_ttft}`,
                          ),
                          ...turn.trace.functions.map(
                            (fn) =>
                              fn.duration !== null &&
                              `${fn.name} tool wait ${fn.duration}`,
                          ),
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    )}
                  </li>
                ))}
              </ol>
            </Section>
          )}
        </div>
      </PageBody>
    </>
  );
}

function Happened({ event }: { event: CallEvent }) {
  switch (event.type) {
    case "heard":
    case "said":
      return (
        <p>
          <span className="font-medium">
            {event.type === "heard" ? "Caller" : "Agent"}:
          </span>{" "}
          {event.text}
        </p>
      );
    case "step":
      return <p className="text-muted-foreground">Step: {event.name}</p>;
    case "collected":
      return (
        <p className="text-muted-foreground">
          Saved{" "}
          {Object.entries(event.fields)
            .map(([field, value]) => `${field}: ${String(value)}`)
            .join(" · ")}
        </p>
      );
    case "backchannel":
    case "clarification":
    case "not_understood":
    case "time_warning":
      return <Activity event={event} />;
    default:
      return (
        <div className="rounded-lg border p-2">
          <Activity event={event} />
        </div>
      );
  }
}

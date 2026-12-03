import { ArrowUpRightIcon } from "lucide-react";

import { ButtonLink } from "@/components/button-link";
import { Badge } from "@/components/ui/badge";
import type { CallEvent } from "@/lib/call-events";
import { formatDuration, languageName } from "@/lib/format";
import { callResult, type getCall } from "@/server/calls/calls";
import { outcomeOf } from "@/server/calls/filters";

import { OUTCOME_BADGE } from "./outcome-tone";

// One call in the Conversations drawer: how it went, its summary, what was saved and what was said.
// The full page (/calls/[id]) has the rest: review, quality, follow-ups, events and latency.

type Call = NonNullable<Awaited<ReturnType<typeof getCall>>>;

export function CallDetail({ call }: { call: Call }) {
  const saved = Object.entries(call.collected ?? {});
  const said = (call.events ?? []).filter(
    (e): e is Extract<CallEvent, { type: "heard" | "said" }> =>
      e.type === "heard" || e.type === "said",
  );
  return (
    <div className="flex min-w-0 flex-col gap-5 py-4">
      <section
        aria-labelledby="drawer-outcome"
        className="grid min-w-0 gap-3 rounded-xl border bg-muted/20 p-4"
      >
        <div className="flex min-w-0 items-center justify-between gap-3">
          <h3
            id="drawer-outcome"
            className="text-xs font-medium tracking-wide text-muted-foreground uppercase"
          >
            Outcome
          </h3>
          {call.endedAt && (
            <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
              {formatDuration(call.startedAt, call.endedAt)}
            </span>
          )}
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Badge variant={OUTCOME_BADGE[outcomeOf(call)]}>
            {callResult(call)}
          </Badge>
          {call.language && (
            <span className="text-xs text-muted-foreground">
              {languageName(call.language)}
            </span>
          )}
        </div>
        {call.failureReason && (
          <p
            role="status"
            className="rounded-lg border border-destructive/25 bg-destructive-soft px-3 py-2 text-sm leading-5 text-destructive"
          >
            {call.failureReason}
          </p>
        )}
      </section>

      <section aria-labelledby="drawer-summary" className="grid min-w-0 gap-2">
        <h3
          id="drawer-summary"
          className="text-xs font-medium tracking-wide text-muted-foreground uppercase"
        >
          Summary
        </h3>
        <p
          className={`rounded-lg border p-3 text-sm leading-6 ${
            call.summary ? "bg-card" : "bg-muted/20 text-muted-foreground"
          }`}
        >
          {call.summary ?? "No summary for this call."}
        </p>
      </section>

      <section aria-labelledby="drawer-saved" className="grid min-w-0 gap-2">
        <h3
          id="drawer-saved"
          className="text-xs font-medium tracking-wide text-muted-foreground uppercase"
        >
          Captured fields
        </h3>
        {saved.length ? (
          <dl className="grid min-w-0 divide-y overflow-hidden rounded-lg border bg-card text-sm">
            {saved.map(([field, value]) => (
              <div
                key={field}
                className="grid min-w-0 grid-cols-[minmax(6rem,0.75fr)_minmax(0,1.25fr)] gap-3 px-3 py-2.5"
              >
                <dt className="min-w-0 break-words text-muted-foreground">
                  {field}
                </dt>
                <dd className="min-w-0 wrap-break-word">{String(value)}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="rounded-lg border border-dashed p-3 text-sm text-muted-foreground">
            Nothing was captured.
          </p>
        )}
      </section>

      <section
        aria-labelledby="drawer-transcript"
        className="grid min-w-0 gap-2"
      >
        <h3
          id="drawer-transcript"
          className="text-xs font-medium tracking-wide text-muted-foreground uppercase"
        >
          Transcript
        </h3>
        {said.length ? (
          <ol
            aria-label="Call transcript"
            className="flex min-w-0 flex-col gap-2 rounded-lg border bg-muted/10 p-3"
          >
            {said.map((event, index) => (
              <li
                key={index}
                className={
                  event.type === "heard"
                    ? "max-w-[88%] self-start rounded-lg bg-muted px-3 py-2 text-sm leading-5 wrap-break-word"
                    : "max-w-[88%] self-end rounded-lg border bg-card px-3 py-2 text-sm leading-5 wrap-break-word"
                }
              >
                <span className="block text-xs text-muted-foreground">
                  {event.type === "heard" ? "Caller" : "Agent"}
                </span>
                {event.text}
              </li>
            ))}
          </ol>
        ) : (
          <p className="rounded-lg border border-dashed p-3 text-sm text-muted-foreground">
            {call.status === "in_progress"
              ? "The call hasn't reported its end yet."
              : "Nothing was said."}
          </p>
        )}
      </section>

      <ButtonLink
        href={`/calls/${call.id}`}
        variant="outline"
        className="min-h-11 w-full justify-center sm:min-h-8 sm:w-fit"
      >
        Open full call
        <ArrowUpRightIcon data-icon="inline-end" aria-hidden />
      </ButtonLink>
    </div>
  );
}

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
    <div className="flex flex-col gap-6">
      <section aria-labelledby="drawer-outcome" className="grid gap-2">
        <h3 id="drawer-outcome" className="font-medium">
          Outcome
        </h3>
        <p className="flex flex-wrap items-center gap-2">
          <Badge variant={OUTCOME_BADGE[outcomeOf(call)]}>
            {callResult(call)}
          </Badge>
          {call.endedAt && (
            <span className="text-muted-foreground">
              {formatDuration(call.startedAt, call.endedAt)}
            </span>
          )}
          {call.language && (
            <span className="text-muted-foreground">
              · {languageName(call.language)}
            </span>
          )}
        </p>
        {call.failureReason && (
          <p className="text-destructive">{call.failureReason}</p>
        )}
      </section>

      <section aria-labelledby="drawer-summary" className="grid gap-2">
        <h3 id="drawer-summary" className="font-medium">
          Summary
        </h3>
        <p className={call.summary ? undefined : "text-muted-foreground"}>
          {call.summary ?? "No summary for this call."}
        </p>
      </section>

      <section aria-labelledby="drawer-saved" className="grid gap-2">
        <h3 id="drawer-saved" className="font-medium">
          Captured fields
        </h3>
        {saved.length ? (
          <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1">
            {saved.map(([field, value]) => (
              <div key={field} className="contents">
                <dt className="text-muted-foreground">{field}</dt>
                <dd className="min-w-0 wrap-break-word">{String(value)}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="text-muted-foreground">Nothing was saved.</p>
        )}
      </section>

      <section aria-labelledby="drawer-transcript" className="grid gap-2">
        <h3 id="drawer-transcript" className="font-medium">
          Transcript
        </h3>
        {said.length ? (
          <ol className="flex flex-col gap-2">
            {said.map((e, i) => (
              <li
                key={i}
                className={
                  e.type === "heard"
                    ? "max-w-[85%] self-start rounded-lg bg-muted px-3 py-2 wrap-break-word"
                    : "max-w-[85%] self-end rounded-lg border px-3 py-2 wrap-break-word"
                }
              >
                <span className="block text-xs text-muted-foreground">
                  {e.type === "heard" ? "Caller" : "Agent"}
                </span>
                {e.text}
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
      </section>

      <ButtonLink href={`/calls/${call.id}`} variant="outline" className="w-fit">
        Open the full call
        <ArrowUpRightIcon data-icon="inline-end" aria-hidden />
      </ButtonLink>
    </div>
  );
}

"use client";

import { PlayIcon } from "lucide-react";
import { useActionState } from "react";

import { runScenariosAction } from "@/app/(app)/agents/actions";
import { Activity } from "@/app/(app)/agents/[id]/test/activity";
import { AddScenario } from "@/app/(app)/agents/[id]/test/add-scenario";
import { Button } from "@/components/ui/button";
import type { ScenarioResult, Verdict } from "@/db/schema";
import { conversation } from "@/lib/call-events";
import { cn } from "@/lib/utils";

// The draft's test scenarios, each played by the voice runtime as a typed call with a simulated caller and
// simulated systems, then judged (src/server/scenarios/). Critical failures block review.

const VERDICT: Record<Verdict, { label: string; dot: string }> = {
  pass: { label: "Passed", dot: "bg-primary" },
  fail: { label: "Failed", dot: "bg-muted-foreground/60" },
  critical: { label: "Critical", dot: "bg-destructive" },
  error: { label: "Didn't run", dot: "border border-muted-foreground" },
};

export type ScenarioRun = {
  results: ScenarioResult[];
  current: boolean;
  critical: number;
  ranAt: string; // formatted on the server, so both renders agree
  ranAtIso: string;
};

export function ScenarioTests({
  agentId,
  count,
  run,
}: {
  agentId: string;
  count: number;
  run?: ScenarioRun;
}) {
  const [state, start, pending] = useActionState(
    () => runScenariosAction(agentId),
    {},
  );
  const passed = run?.results.filter((r) => r.verdict === "pass").length ?? 0;

  return (
    <section
      aria-labelledby="scenarios"
      className="flex flex-col gap-4 border-t pt-6"
    >
      <div className="flex flex-col gap-1">
        <h2 id="scenarios" className="text-lg font-semibold">
          Scenario tests
        </h2>
        <p className="text-muted-foreground">
          Plays the draft&apos;s {count} test scenario{count === 1 ? "" : "s"}{" "}
          as typed calls: an AI plays the caller and the business&apos;s systems
          (nothing real is booked or changed), then another AI judges what the
          agent did. It takes a minute or two and uses Sarvam credits.
        </p>
      </div>
      <form action={start} className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending || count === 0}>
          <PlayIcon aria-hidden />
          {pending
            ? "Running the tests…"
            : run
              ? "Run them again"
              : "Run scenario tests"}
        </Button>
        <p
          role="status"
          className={state.error ? "text-destructive" : "text-muted-foreground"}
        >
          {state.error ??
            (pending
              ? `Playing ${count} call${count === 1 ? "" : "s"}, a few at a time…`
              : "")}
        </p>
      </form>
      <AddScenario agentId={agentId} />

      {run && (
        <div className="flex flex-col gap-3">
          <p>
            <span className="font-medium">
              {passed} of {run.results.length} passed
            </span>
            {run.critical > 0 && (
              <span className="text-destructive">
                {" "}
                · {run.critical} critical: fix{" "}
                {run.critical === 1 ? "it" : "them"} before review
              </span>
            )}
            <span className="text-muted-foreground">
              {" "}
              · run <time dateTime={run.ranAtIso}>{run.ranAt}</time>
            </span>
          </p>
          {!run.current && (
            <p role="note" className="rounded-lg border p-3">
              The draft has changed since this run. Run the tests again to check
              the current version.
            </p>
          )}
          <ol className="flex flex-col gap-2">
            {run.results.map((result, i) => (
              <li key={i}>
                <Result result={result} />
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}

function Result({ result }: { result: ScenarioResult }) {
  const verdict = VERDICT[result.verdict];
  const lines = conversation(result.events);
  const activity = result.events.filter((e) =>
    ["tool", "knowledge", "language", "language_error", "ended"].includes(
      e.type,
    ),
  );
  return (
    <details className="rounded-lg border bg-card">
      <summary className="cursor-pointer p-3">
        <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1 align-top">
          <span className="inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium">
            <span
              aria-hidden
              className={cn("size-1.5 rounded-full", verdict.dot)}
            />
            {verdict.label}
          </span>
          <span className="font-medium">{result.name}</span>
        </span>
        <span
          className={cn(
            "mt-1 block",
            result.verdict === "critical"
              ? "text-destructive"
              : "text-muted-foreground",
          )}
        >
          {result.reason}
        </span>
        {result.suggestion && (
          <span className="mt-1 block">
            <span className="font-medium">Suggestion:</span> {result.suggestion}
          </span>
        )}
      </summary>
      <div className="flex flex-col gap-4 border-t p-3">
        <dl className="grid gap-x-3 gap-y-1 sm:grid-cols-[max-content_1fr]">
          <dt className="text-muted-foreground">The caller</dt>
          <dd className="wrap-break-word">{result.caller}</dd>
          <dt className="text-muted-foreground">Expected</dt>
          <dd className="wrap-break-word">{result.expect}</dd>
        </dl>
        {lines.length > 0 && (
          <ol className="flex flex-col gap-1">
            {lines.map((line, i) => (
              <li key={i} className="wrap-break-word">
                <span className="font-medium">
                  {line.who === "agent" ? "Agent" : "Caller"}:
                </span>{" "}
                {line.text}
              </li>
            ))}
          </ol>
        )}
        {activity.length > 0 && (
          <ol className="flex flex-col gap-2">
            {activity.map((e, i) => (
              <li key={i} className="rounded-lg border p-2">
                <Activity event={e} />
              </li>
            ))}
          </ol>
        )}
        {result.endedBy === "turn_limit" && (
          <p className="text-muted-foreground">
            The test stopped at its turn limit (10 caller turns).
          </p>
        )}
      </div>
    </details>
  );
}

import { type CallEvent, type HandoffSummary, short } from "@/lib/call-events";

/** What a person taking over the call is handed. */
export function HandoffDetails({ summary }: { summary: HandoffSummary }) {
  const collected = Object.entries(summary.collected);
  const rows: [string, string][] = [
    ["Why", summary.reason],
    ["Language", summary.language],
    [
      "Given",
      collected.map(([k, v]) => `${k}: ${String(v)}`).join(" · ") || "Nothing",
    ],
    ["Steps", summary.steps.join(" → ") || "None"],
    ["Tried", summary.tools.join(" · ") || "No tools"],
    [
      "Caller said",
      summary.caller_said.map((t) => `“${t}”`).join(" ") || "Nothing",
    ],
  ];
  return (
    <dl className="mt-1 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-xs">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="min-w-0 wrap-break-word">{short(value)}</dd>
        </div>
      ))}
    </dl>
  );
}

/** One tool run, knowledge search, language switch, listening sound or ending, for the test console. */
export function Activity({ event }: { event: CallEvent }) {
  switch (event.type) {
    case "tool":
      return (
        <details className="min-w-0 wrap-break-word">
          <summary
            className={
              event.ok || event.needs_confirmation
                ? undefined
                : "text-destructive"
            }
          >
            {event.ok
              ? "Ran"
              : event.needs_confirmation
                ? "Waiting for the caller's yes:"
                : "Failed:"}{" "}
            {event.name} · {event.ms} ms
          </summary>
          <p className="mt-1 min-w-0 text-xs text-muted-foreground wrap-break-word">
            Sent {JSON.stringify(event.input)}
          </p>
          <p className="mt-1 min-w-0 text-xs wrap-break-word">
            {short(event.ok ? (event.result ?? "") : (event.error ?? ""))}
          </p>
        </details>
      );
    case "knowledge":
      return (
        <details className="min-w-0 wrap-break-word">
          <summary className={event.error ? "text-destructive" : undefined}>
            Searched “{event.query}” ·{" "}
            {event.error ??
              `${event.passages?.length ?? 0} passage${event.passages?.length === 1 ? "" : "s"}`}
          </summary>
          <ul className="mt-1 flex min-w-0 flex-col gap-1 text-xs wrap-break-word">
            {event.passages?.map((p, i) => (
              <li key={i} className="min-w-0 wrap-break-word">
                <span className="text-muted-foreground">
                  {p.document}
                  {p.page ? `, page ${p.page}` : ""}:
                </span>{" "}
                {short(p.text, 160)}
              </li>
            ))}
          </ul>
        </details>
      );
    case "language":
      return (
        <p className="min-w-0 wrap-break-word">Switched to {event.language}</p>
      );
    case "language_error":
      return (
        <p className="min-w-0 wrap-break-word text-destructive">
          Couldn&apos;t switch to {event.language}: {event.error}
        </p>
      );
    case "llm_error":
      return (
        <p className="min-w-0 wrap-break-word text-destructive">
          {event.error}
        </p>
      );
    case "backchannel": // older calls only: the agent no longer makes listening sounds
      return (
        <p className="text-xs text-muted-foreground">
          Listening sound: “{event.text}”
        </p>
      );
    case "clarification":
      return (
        <p className="text-muted-foreground">
          {event.kind === "partial"
            ? "Asked the caller to repeat part of it"
            : "Asked the caller to repeat"}
        </p>
      );
    case "not_understood":
      return (
        <p className="text-muted-foreground">
          Couldn&apos;t hear the caller after {event.turns}{" "}
          {event.turns === 1 ? "try" : "tries"}
        </p>
      );
    case "handoff_requested":
      return (
        <details className="min-w-0 wrap-break-word">
          <summary>Asked for a person: {short(event.reason, 160)}</summary>
          <HandoffDetails summary={event.summary} />
        </details>
      );
    case "handoff_succeeded":
      return (
        <p className="min-w-0 wrap-break-word">
          Transferred to {event.team ?? "a person"}
        </p>
      );
    case "handoff_failed":
      return (
        <p className="min-w-0 wrap-break-word text-destructive">
          The transfer failed: {event.reason} The agent offered the fallback.
        </p>
      );
    case "time_warning":
      return (
        <p className="text-muted-foreground">
          Warned the caller: {event.seconds_left} s left
        </p>
      );
    case "ended":
      return (
        <p>
          {event.outcome === "handoff"
            ? "Handed over to a person; the call ended"
            : event.outcome === "time_limit"
              ? "The call reached its time limit and was ended"
              : "The call ended"}
        </p>
      );
    default:
      return null;
  }
}

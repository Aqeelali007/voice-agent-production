import type { CallEvent } from "@/lib/call-events";

// A phone call's transfer to a person, as calls.transfer keeps it (telephony/transfer.ts), and the call event its
// outcome adds. No database or network here: the call history (server/calls/calls.ts) uses it too.

export type TransferRecord = {
  state: "dialing" | "answered" | "failed";
  reason?: string;
  started_at: string;
  ended_at?: string;
  destination: string | null; // masked, "••••1234"
  team: string | null;
  deadline_at?: string; // still "dialing" after this, it has failed (no result came)
  resumed?: boolean; // the caller went back to the agent on a new stream
  merged?: boolean; // that (later) session's report is in the call's record
  first_reported?: boolean; // the first session's report is in the call's record
};

/** The transfer as it stands now: one still dialing past its deadline has failed. */
export function settled(transfer: TransferRecord, now = Date.now()) {
  return transfer.state === "dialing" &&
    transfer.deadline_at &&
    now > Date.parse(transfer.deadline_at)
    ? {
        ...transfer,
        state: "failed" as const,
        reason: "No one from the team took the call in time.",
        ended_at: new Date(now).toISOString(),
      }
    : transfer;
}

/** The call event a transfer's known outcome adds (the same as services/voice/voice/flow.py's). */
function outcomeEvent(transfer: TransferRecord | null): CallEvent | undefined {
  if (transfer?.state === "answered")
    return { type: "handoff_succeeded", team: transfer.team };
  if (transfer?.state === "failed")
    return {
      type: "handoff_failed",
      reason: transfer.reason ?? "The transfer didn't go through.",
    };
  return undefined;
}

/** The events with the transfer's outcome after its request, unless they already say how it went. */
export function withTransferOutcome(
  events: CallEvent[],
  transfer: TransferRecord | null,
): CallEvent[] {
  const event = outcomeEvent(transfer);
  const asked = events.findLastIndex((e) => e.type === "handoff_requested");
  if (!event || asked < 0) return events;
  const told = events
    .slice(asked + 1)
    .some((e) => e.type === "handoff_succeeded" || e.type === "handoff_failed");
  return told ? events : [...events, event];
}

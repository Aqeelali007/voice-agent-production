import type { CallStatus, CommitmentStatus } from "@/db/schema";
import type { CallEvent, CallOutcome } from "@/lib/call-events";

// Call quality (new_features.md 9.2): no single score. Some checks are measured from the call's stored record (here,
// no model); the rest are the AI's verdicts from the post-call analysis (server/improvements/analysis.ts), each
// with a quote. The two are always shown apart, under their own headings.

export type Verdict = "pass" | "fail" | "not_applicable";
export const VERDICTS: Record<Verdict, string> = {
  pass: "Pass",
  fail: "Fail",
  not_applicable: "Doesn't apply",
};

/** What the AI judges from the transcript; `ask` is what its prompt asks about each. */
export const RUBRIC = {
  objective: {
    label: "Reached the call's goal",
    ask: "the agent achieved its purpose on this call",
  },
  requirements: {
    label: "Collected the details it needed",
    ask: "the agent collected the details its flow needs from the caller",
  },
  policy: {
    label: "Kept to the business rules",
    ask: "the agent kept to its rules",
  },
  repetition: {
    label: "No needless repetition",
    ask: "the agent avoided repeating itself or asking for something it already had",
  },
  resolved: {
    label: "The caller's need was resolved",
    ask: "the caller got what they called for",
  },
} as const;
export type RubricItem = keyof typeof RUBRIC;
export type RubricVerdict = {
  item: RubricItem;
  verdict: Verdict;
  evidence: string; // a quote from the call, masked as the AI saw it; empty when none was found in the call
};

/** What is measured from the call's own record. */
export const CHECKS = {
  finished: "Ended normally",
  repeats: "No repeat requests",
  understood: "Made out the caller",
  handoff: "Transfer worked",
  tools: "Tools worked",
  language: "Language switches worked",
} as const;
export type Check = keyof typeof CHECKS;
export type Measured = { check: Check; verdict: Verdict; evidence: string };

const times = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * The measured checks of one call, from its status, outcome and events (only these event types are read:
 * clarification, not_understood, handoff_*, tool, language, language_error).
 */
export function measuredChecks(call: {
  status: CallStatus;
  outcome: CallOutcome | null;
  heard: boolean; // the caller said something
  events: CallEvent[];
}): Measured[] {
  const { events } = call;
  const of = <T extends CallEvent["type"]>(type: T) =>
    events.filter((e): e is Extract<CallEvent, { type: T }> => e.type === type);
  const checks: Measured[] = [];
  const add = (check: Check, verdict: Verdict, evidence: string) =>
    checks.push({ check, verdict, evidence });

  if (call.status === "failed") add("finished", "fail", "The call failed.");
  else if (call.status === "in_progress")
    add("finished", "not_applicable", "The call hasn't reported its end.");
  else if (call.outcome === "time_limit")
    add("finished", "fail", "Cut off at its time limit.");
  else if (call.outcome === null)
    add("finished", "not_applicable", "The caller hung up.");
  else
    add(
      "finished",
      "pass",
      call.outcome === "handoff"
        ? "Handed to a person."
        : "The agent ended the call.",
    );

  const repeats = of("clarification").length;
  const lost = of("not_understood").at(-1);
  if (!call.heard) {
    add("repeats", "not_applicable", "The caller said nothing.");
    add("understood", "not_applicable", "The caller said nothing.");
  } else {
    add(
      "repeats",
      repeats ? "fail" : "pass",
      repeats
        ? `Asked the caller to repeat ${times(repeats, "time")}.`
        : "Never asked the caller to repeat.",
    );
    add(
      "understood",
      lost ? "fail" : "pass",
      lost
        ? `Couldn't make out the caller after ${lost.turns === 1 ? "1 try" : `${lost.turns} tries`}.`
        : "The agent never gave up on the caller.",
    );
  }

  const transfer = events.findLast(
    (e) => e.type === "handoff_succeeded" || e.type === "handoff_failed",
  );
  if (!of("handoff_requested").length)
    add("handoff", "not_applicable", "No transfer was asked for.");
  else if (transfer?.type === "handoff_succeeded")
    add("handoff", "pass", "The call was transferred.");
  else if (transfer?.type === "handoff_failed")
    add("handoff", "fail", `The transfer failed: ${transfer.reason}`);
  else
    add(
      "handoff",
      "not_applicable",
      "No result was recorded for the transfer.",
    );

  const runs = of("tool");
  const failed = runs.filter((r) => !r.ok);
  if (!runs.length) add("tools", "not_applicable", "No tools ran.");
  else if (failed.length)
    add(
      "tools",
      "fail",
      `${failed.length} of ${times(runs.length, "run")} failed: ${[...new Set(failed.map((r) => r.name))].join(", ")}.`,
    );
  else add("tools", "pass", `${times(runs.length, "run")}, all worked.`);

  // The last switch decides: one that failed and then worked is fine. A language chosen on the Test page isn't
  // a switch the agent made.
  const last = events.findLast(
    (e) =>
      e.type === "language_error" ||
      (e.type === "language" && e.source !== "selected"),
  );
  if (last?.type === "language_error")
    add("language", "fail", `The switch to ${last.language} failed.`);
  else if (last?.type === "language")
    add("language", "pass", `Switched to ${last.language}.`);
  else add("language", "not_applicable", "No switch.");
  return checks;
}

export const FOLLOW_UPS_LABEL = "Promised follow-ups done";

/**
 * Whether the call's promises were carried out: the promises are found by the AI, their status is marked by the
 * team, so this isn't measured from the call. Null: not checked yet (no promises and no finished analysis).
 */
export function followUpCheck(
  followUps: CommitmentStatus[],
  analysed: boolean,
): { verdict: Verdict; evidence: string } | null {
  const done = followUps.filter((s) => s === "done").length;
  const notDone = followUps.filter((s) => s === "failed").length;
  if (!followUps.length)
    return analysed
      ? { verdict: "not_applicable", evidence: "No promises found." }
      : null;
  if (notDone)
    return {
      verdict: "fail",
      evidence: `${notDone} of ${followUps.length} marked failed.`,
    };
  if (done === followUps.length)
    return {
      verdict: "pass",
      evidence: `All ${followUps.length} marked done.`,
    };
  return {
    verdict: "not_applicable",
    evidence: `${followUps.length - done} of ${followUps.length} still to do.`,
  };
}

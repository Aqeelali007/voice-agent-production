import { describe, expect, test } from "vitest";

import type { CallEvent } from "@/lib/call-events";
import { followUpCheck, measuredChecks } from "@/lib/quality";

// The measured quality checks: from a call's status, outcome, events and follow-ups, no model.

const call = (fields: Partial<Parameters<typeof measuredChecks>[0]> = {}) => ({
  status: "ended" as const,
  outcome: "ended" as const,
  heard: true,
  events: [] as CallEvent[],
  ...fields,
});
const verdicts = (...args: Parameters<typeof measuredChecks>) =>
  Object.fromEntries(measuredChecks(...args).map((m) => [m.check, m.verdict]));
const evidence = (...args: Parameters<typeof measuredChecks>) =>
  Object.fromEntries(measuredChecks(...args).map((m) => [m.check, m.evidence]));

const tool = (ok: boolean, name = "Check stock"): CallEvent => ({
  type: "tool",
  tool: "check_stock",
  name,
  input: {},
  ok,
  ms: 5,
});

describe("measured call-quality checks", () => {
  test("a plain call: ended by the agent, heard first time, nothing else to judge", () => {
    expect(verdicts(call())).toEqual({
      finished: "pass",
      repeats: "pass",
      understood: "pass",
      handoff: "not_applicable",
      tools: "not_applicable",
      language: "not_applicable",
    });
    expect(evidence(call()).understood).toBe(
      "The agent never gave up on the caller.",
    );
  });

  test("how the call ended: time limit and errors fail, a hang-up or an unfinished call doesn't apply", () => {
    const finished = (fields: Parameters<typeof call>[0]) =>
      verdicts(call(fields)).finished;
    expect(finished({ outcome: "handoff" })).toBe("pass");
    expect(finished({ outcome: "time_limit" })).toBe("fail");
    expect(finished({ status: "failed", outcome: null })).toBe("fail");
    expect(finished({ outcome: null })).toBe("not_applicable");
    expect(finished({ status: "in_progress", outcome: null })).toBe(
      "not_applicable",
    );
  });

  test("repeat requests and turns the agent couldn't make out, counted from the events", () => {
    const events: CallEvent[] = [
      { type: "clarification", kind: "partial" },
      { type: "clarification", kind: "repeat" },
      { type: "not_understood", turns: 3 },
    ];
    expect(verdicts(call({ events }))).toMatchObject({
      repeats: "fail",
      understood: "fail",
    });
    expect(evidence(call({ events }))).toMatchObject({
      repeats: "Asked the caller to repeat 2 times.",
      understood: "Couldn't make out the caller after 3 tries.",
    });
    // A caller who said nothing gives nothing to judge here.
    expect(verdicts(call({ events, heard: false }))).toMatchObject({
      repeats: "not_applicable",
      understood: "not_applicable",
    });
  });

  test("handoff: worked, failed, or ended before the transfer finished", () => {
    const requested: CallEvent = {
      type: "handoff_requested",
      reason: "wants a refund",
      summary: {
        reason: "wants a refund",
        language: "English",
        collected: {},
        steps: [],
        tools: [],
        caller_said: [],
      },
    };
    const handoff = (events: CallEvent[]) => verdicts(call({ events })).handoff;
    expect(handoff([requested, { type: "handoff_succeeded" }])).toBe("pass");
    expect(
      handoff([requested, { type: "handoff_failed", reason: "no line" }]),
    ).toBe("fail");
    expect(handoff([requested])).toBe("not_applicable");
    expect(
      evidence(
        call({
          events: [requested, { type: "handoff_failed", reason: "no line" }],
        }),
      ).handoff,
    ).toBe("The transfer failed: no line");
  });

  test("tools and language switches", () => {
    expect(verdicts(call({ events: [tool(true), tool(true)] })).tools).toBe(
      "pass",
    );
    const mixed = call({ events: [tool(true), tool(false, "Book slot")] });
    expect(verdicts(mixed).tools).toBe("fail");
    expect(evidence(mixed).tools).toBe("1 of 2 runs failed: Book slot.");

    const switched: CallEvent = { type: "language", language: "Hindi" };
    const failed: CallEvent = {
      type: "language_error",
      language: "Telugu",
      error: "timeout",
    };
    expect(verdicts(call({ events: [switched] })).language).toBe("pass");
    expect(verdicts(call({ events: [switched, failed] })).language).toBe(
      "fail",
    );
    // The last switch decides: a failed one that then worked passes.
    expect(verdicts(call({ events: [failed, switched] })).language).toBe(
      "pass",
    );
    // A language chosen on the Test page isn't the agent's switch.
    const selected: CallEvent = { ...switched, source: "selected" };
    expect(verdicts(call({ events: [selected] })).language).toBe(
      "not_applicable",
    );
    expect(verdicts(call({ events: [failed, selected] })).language).toBe(
      "fail",
    );
  });

  test("follow-ups aren't measured: all done passes, any failed fails, open ones don't count yet", () => {
    const followUps = (statuses: ("open" | "done" | "failed")[]) =>
      followUpCheck(statuses, true)?.verdict;
    expect(followUps(["done", "done"])).toBe("pass");
    expect(followUps(["done", "failed"])).toBe("fail");
    expect(followUps(["done", "open"])).toBe("not_applicable");
    expect(followUpCheck(["done", "open"], true)?.evidence).toBe(
      "1 of 2 still to do.",
    );
    // No promises: none found after an analysis, or not checked yet without one.
    expect(followUpCheck([], true)).toEqual({
      verdict: "not_applicable",
      evidence: "No promises found.",
    });
    expect(followUpCheck([], false)).toBeNull();
    expect(measuredChecks(call()).map((m) => m.check)).not.toContain(
      "follow_ups",
    );
  });
});

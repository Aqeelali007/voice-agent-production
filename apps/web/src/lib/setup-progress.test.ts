import { describe, expect, test } from "vitest";

import {
  CREATION_STEPS,
  type SetupState,
  setupDone,
} from "@/lib/setup-progress";

const state = (over: Partial<SetupState> = {}): SetupState => ({
  described: true,
  blockers: 0,
  designed: true,
  problemParts: [],
  approved: false,
  ...over,
});
const done = (over: Partial<SetupState>) =>
  Object.entries(setupDone(state(over)))
    .filter(([, d]) => d)
    .map(([id]) => id);

describe("setup progress", () => {
  test("a fresh description with critical questions open has only the description done", () => {
    expect(done({ blockers: 2, designed: false })).toEqual(["describe"]);
  });

  test("answering the critical questions completes Questions before anything is generated", () => {
    expect(done({ blockers: 0, designed: false })).toEqual([
      "describe",
      "questions",
    ]);
  });

  test("each later step is done when the draft has no problems in its part", () => {
    expect(done({ problemParts: ["flow", "tools"] })).toEqual([
      "describe",
      "questions",
      "voice",
    ]);
    expect(done({ problemParts: [] })).toEqual([
      "describe",
      "questions",
      "flow",
      "voice",
    ]);
  });

  test("Test and Review are done together, once the draft is approved", () => {
    for (const step of ["test", "review"]) {
      expect(done({ approved: false })).not.toContain(step);
      expect(done({ approved: true })).toContain(step);
    }
  });

  test("a designed agent's questions are done, whatever its AI builder conversation still needs", () => {
    expect(done({ blockers: 2, designed: true })).toContain("questions");
  });

  test("making an agent has exactly three steps", () => {
    expect(CREATION_STEPS.map((s) => s.label)).toEqual([
      "Describe",
      "Questions",
      "Review and create",
    ]);
  });

  test("an agent without a builder conversation counts its questions as answered once designed", () => {
    expect(done({ described: false, blockers: null, designed: true })).toEqual([
      "describe",
      "questions",
      "flow",
      "voice",
    ]);
    expect(done({ described: false, blockers: null, designed: false })).toEqual(
      [],
    );
  });
});

import { describe, expect, test } from "vitest";

import { type SetupState, setupDone } from "@/lib/setup-progress";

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
    expect(done({ problemParts: ["flow", "tests", "tools"] })).toEqual([
      "describe",
      "questions",
      "voice",
    ]);
    expect(done({ problemParts: [] })).toEqual([
      "describe",
      "questions",
      "flow",
      "voice",
      "test",
    ]);
    expect(done({ approved: true })).toContain("review");
  });

  test("an agent without a builder conversation counts its questions as answered once designed", () => {
    expect(done({ described: false, blockers: null, designed: true })).toEqual([
      "describe",
      "questions",
      "flow",
      "voice",
      "test",
    ]);
    expect(done({ described: false, blockers: null, designed: false })).toEqual(
      [],
    );
  });
});

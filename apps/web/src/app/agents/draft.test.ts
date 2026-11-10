import { expect, test } from "vitest";

import { configFixture } from "@/test/setup";

import { toConfig, toDraft } from "./draft";

const VALID = configFixture("valid/restaurant-booking-telugu.json");

test("a config survives the round trip through the form unchanged", () => {
  expect(toConfig(toDraft(VALID))).toEqual(VALID);
});

test("guardrails are one per line, blank lines dropped", () => {
  const draft = {
    ...toDraft(VALID),
    guardrails: "  No discounts.\n\nNo politics. \n",
  };
  expect(toConfig(draft)?.guardrails).toEqual([
    "No discounts.",
    "No politics.",
  ]);
});

test.each(["{ not json", "[]", "null", '"text"'])(
  "an outcome schema that isn't a JSON object is refused: %s",
  (outcome) => {
    expect(
      toConfig({ ...toDraft(VALID), outcome_schema: outcome }),
    ).toBeUndefined();
  },
);

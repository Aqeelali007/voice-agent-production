import { describe, expect, test } from "vitest";

import { PERSONALITIES, prefill } from "@/lib/personalities";

const BLANK = { name: "", caller: "", expect: "" };

describe("customer personalities on the Test page", () => {
  test("a type fills an empty form", () => {
    expect(prefill(BLANK, BLANK, PERSONALITIES.busy)).toEqual(
      PERSONALITIES.busy,
    );
  });

  test("another type replaces the previous type's text but never what the user typed", () => {
    const typed = { ...PERSONALITIES.busy, name: "Rush-hour caller" };
    expect(prefill(typed, PERSONALITIES.busy, PERSONALITIES.angry)).toEqual({
      name: "Rush-hour caller",
      caller: PERSONALITIES.angry.caller,
      expect: PERSONALITIES.angry.expect,
    });
    // Blank clears the type's text only.
    expect(prefill(typed, PERSONALITIES.busy, BLANK)).toEqual({
      ...BLANK,
      name: "Rush-hour caller",
    });
    // Text typed before any type was chosen stays.
    const own = { name: "", caller: "My own caller", expect: "  " };
    expect(prefill(own, BLANK, PERSONALITIES.negotiator)).toEqual({
      name: PERSONALITIES.negotiator.name,
      caller: "My own caller",
      expect: PERSONALITIES.negotiator.expect,
    });
  });
});

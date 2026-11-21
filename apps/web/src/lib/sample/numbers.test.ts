import { describe, expect, test } from "vitest";

import { SAMPLE_NUMBERS } from "./data";
import { findNumbers, SEARCH_EXAMPLE } from "./numbers";

describe("finding a number", () => {
  test("lists only the chosen kind", () => {
    expect(findNumbers(SAMPLE_NUMBERS, "Mobile", "")).toHaveLength(30);
    expect(findNumbers(SAMPLE_NUMBERS, "Landline", "")).toHaveLength(20);
  });

  test("matches digits anywhere, ignoring spaces and symbols in both", () => {
    const [first] = findNumbers(SAMPLE_NUMBERS, "Landline", "");
    const tail = first!.number.replace(/\D/g, "").slice(-5); // spans the space in "+91 80 4130 1234"
    const spaced = `${tail.slice(0, 2)} ${tail.slice(2)}`;
    expect(findNumbers(SAMPLE_NUMBERS, "Landline", spaced)).toContainEqual(first);
    expect(findNumbers(SAMPLE_NUMBERS, "Mobile", spaced)).not.toContainEqual(first);
  });

  test("the search box's example finds numbers of both kinds", () => {
    expect(findNumbers(SAMPLE_NUMBERS, "Mobile", SEARCH_EXAMPLE)).not.toEqual([]);
    expect(findNumbers(SAMPLE_NUMBERS, "Landline", SEARCH_EXAMPLE)).not.toEqual([]);
  });

  test("finds nothing for digits no number has", () => {
    expect(findNumbers(SAMPLE_NUMBERS, "Mobile", "0000000000000")).toEqual([]);
  });
});

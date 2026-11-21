import { describe, expect, test } from "vitest";

import { ALL_PAGES, currentSection } from "./nav";

describe("currentSection", () => {
  test("picks the longest matching page", () => {
    expect(currentSection("/agents/new")).toBe("/agents/new");
    expect(currentSection("/agents/123/voice")).toBe("/agents");
    expect(currentSection("/billing/add")).toBe("/billing");
    expect(currentSection("/calls")).toBe("/calls");
  });

  test("no match for unknown paths, a lookalike prefix, or an unknown pathname", () => {
    expect(currentSection("/nowhere")).toBeUndefined();
    expect(currentSection("/callsx")).toBeUndefined();
    expect(currentSection(undefined)).toBeUndefined();
  });

  test("every page has its own href", () => {
    const hrefs = ALL_PAGES.map((p) => p.href);
    expect(new Set(hrefs).size).toBe(hrefs.length);
  });
});

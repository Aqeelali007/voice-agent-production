import { describe, expect, test } from "vitest";

import { ALL_PAGES } from "./nav";
import { nextStep, TOUR_STEPS, tourPosition } from "./tour";

describe("product tour steps", () => {
  test("has 8 steps, each pointing at a page that is in the sidebar", () => {
    expect(TOUR_STEPS).toHaveLength(8);
    const hrefs = ALL_PAGES.map((p) => p.href);
    for (const { target } of TOUR_STEPS) {
      const href = /a\[href="([^"]+)"\]/.exec(target)?.[1];
      if (href) expect(hrefs).toContain(href);
    }
  });

  const all = () => true;

  test("starts at the first step and walks forward and back", () => {
    expect(nextStep(-1, 1, all)).toBe(0);
    expect(nextStep(0, 1, all)).toBe(1);
    expect(nextStep(1, -1, all)).toBe(0);
  });

  test("ends past the last step and before the first", () => {
    expect(nextStep(TOUR_STEPS.length - 1, 1, all)).toBeNull();
    expect(nextStep(0, -1, all)).toBeNull();
  });

  test("skips steps whose target is absent, both ways", () => {
    const present = (i: number) => i !== 1 && i !== 2;
    expect(nextStep(0, 1, present)).toBe(3);
    expect(nextStep(3, -1, present)).toBe(0);
    expect(nextStep(-1, 1, (i) => i === 5)).toBe(5);
  });

  test("finds nothing when no target is on screen", () => {
    expect(nextStep(-1, 1, () => false)).toBeNull();
  });
});

describe("step counter", () => {
  test("counts only the steps that will show", () => {
    const present = (i: number) => i !== 1 && i !== 5 && i !== 6;
    expect(tourPosition(0, present)).toMatchObject({ n: 1, of: 5 });
    expect(tourPosition(4, present)).toMatchObject({ n: 4, of: 5 });
    expect(tourPosition(7, present)).toMatchObject({ n: 5, of: 5 }); // right after "4 of 5": no jump
    expect(tourPosition(7, present).shown).toEqual([0, 2, 3, 4, 7]);
  });
});

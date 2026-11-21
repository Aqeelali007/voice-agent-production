import { describe, expect, test } from "vitest";

import {
  hoursLine,
  parseHoursLine,
} from "@/app/(app)/agents/[id]/builder/requirement-fields";

describe("opening hours in the requirements form", () => {
  test("a line reads back as days, opening and closing time", () => {
    const hours = { days: "Mon–Sat", opens: "09:00", closes: "18:30" };
    expect(parseHoursLine(hoursLine(hours))).toEqual(hours);
    expect(parseHoursLine("  Mon - Fri 10:00 - 19:00 ")).toEqual({
      days: "Mon - Fri",
      opens: "10:00",
      closes: "19:00",
    });
    expect(parseHoursLine("weekdays")).toBeUndefined();
  });
});

import { describe, expect, test } from "vitest";

import { toCsv } from "./csv";

describe("toCsv", () => {
  test("quotes every cell and doubles quotes inside it", () => {
    expect(toCsv([["Agent", "Calls"], ['Asha "front desk", Bengaluru', 3]])).toBe(
      '"Agent","Calls"\r\n"Asha ""front desk"", Bengaluru","3"',
    );
  });

  test("a cell that starts like a formula stays text", () => {
    expect(toCsv([["=HYPERLINK(1)", "+91 98450", "-5", "@x", "ok"]])).toBe(
      `"'=HYPERLINK(1)","'+91 98450","'-5","'@x","ok"`,
    );
  });
});

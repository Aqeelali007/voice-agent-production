import { describe, expect, test } from "vitest";

import { SAMPLE_CALLS } from "./data";
import { consentCsv, consentLog, doNotCallError } from "./settings";

describe("consent log", () => {
  test("has a row per sample call", () => {
    const rows = consentLog();
    expect(rows).toHaveLength(SAMPLE_CALLS.length);
    expect(rows[0]).toMatchObject({
      callId: SAMPLE_CALLS[0]!.id,
      caller: SAMPLE_CALLS[0]!.contact,
    });
  });

  test("exports as CSV with a header and one line per row", () => {
    const lines = consentCsv(consentLog()).split("\r\n");
    // Through the calls CSV helper (its own tests cover quoting and formulas): every cell quoted.
    expect(lines[0]).toBe('"Call ID","Caller","Phone","When","Notice"');
    expect(lines).toHaveLength(SAMPLE_CALLS.length + 1);
    expect(lines[1]).toContain('"Today, '); // the comma in "When" is quoted
  });
});

describe("do-not-call list", () => {
  const list = ["+91 98450 21734"];

  test("accepts a new number in any common format", () => {
    expect(doNotCallError("+91 99000-12345", list)).toBeNull();
    expect(doNotCallError("(080) 4718 2290", list)).toBeNull();
  });

  test("rejects empty, malformed, too short or long, and duplicate numbers", () => {
    expect(doNotCallError("  ", list)).toMatch(/Enter/);
    expect(doNotCallError("98450abc", list)).toMatch(/digits only/);
    expect(doNotCallError("12345", list)).toMatch(/8 to 15/);
    expect(doNotCallError("1".repeat(16), list)).toMatch(/8 to 15/);
    expect(doNotCallError("+919845021734", list)).toMatch(/already/);
  });

  test("finds a duplicate written with or without +91 or a leading 0", () => {
    for (const same of ["98450 21734", "098450 21734", "91 98450 21734"])
      expect(doNotCallError(same, list)).toMatch(/already/);
    expect(doNotCallError("+91 98450 21734", ["09845021734"])).toMatch(
      /already/,
    );
    expect(doNotCallError("98450 21735", list)).toBeNull();
  });
});

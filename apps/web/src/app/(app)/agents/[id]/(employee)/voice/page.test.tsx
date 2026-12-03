import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

describe("voice settings route presentation", () => {
  test("preserves loading and empty/not-designed routing", () => {
    const source = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");

    expect(source).toContain("Loading voice settings");
    expect(source).toContain("Not designed yet");
    expect(source).toContain("VoiceForm");
  });
});

import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

import { polishPcm } from "@/server/voice/polish";

const fixture = JSON.parse(
  readFileSync(
    new URL(
      "../../../../../packages/agent-config/fixtures/voice-polish.json",
      import.meta.url,
    ),
    "utf8",
  ),
) as { input: number[]; output: number[] };

describe("voice polish port", () => {
  test("matches the Python VoiceLevel + VoicePolish within 1 LSB", () => {
    const out = polishPcm(Int16Array.from(fixture.input));
    expect(out.length).toBe(fixture.output.length);
    const worst = Math.max(
      ...out.map((v, i) => Math.abs(v - fixture.output[i]!)),
    );
    console.log("max abs diff vs Python:", worst);
    expect(worst).toBeLessThanOrEqual(1);
  });

  test("never passes the ceiling, and silence stays silence", () => {
    const loud = polishPcm(new Int16Array(1600).fill(32767));
    expect(Math.max(...loud.map(Math.abs))).toBeLessThanOrEqual(29204);
    expect(polishPcm(new Int16Array(800)).every((v) => v === 0)).toBe(true);
  });
});

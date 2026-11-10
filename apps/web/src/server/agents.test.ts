import { afterEach, describe, expect, test, vi } from "vitest";

import { configFixture } from "@/test/setup";

import {
  createAgent,
  getAgent,
  listAgents,
  updateAgent,
  validateAgentConfig,
} from "./agents";

const VALID = configFixture("valid/restaurant-booking-telugu.json");

describe("validateAgentConfig", () => {
  test("accepts a valid config", () => {
    expect(validateAgentConfig(VALID)).toEqual({ ok: true, config: VALID });
  });

  test("keys errors by field path, with Required for blank text", () => {
    const input = {
      ...VALID,
      name: "  ",
      flow: [{ name: "party", instruction: "" }],
    };
    expect(validateAgentConfig(input)).toEqual({
      ok: false,
      errors: { name: "Required", "flow.0.instruction": "Required" },
    });
  });

  test("rejects fields outside the contract", () => {
    expect(validateAgentConfig({ ...VALID, admin: true }).ok).toBe(false);
  });
});

describe("storage", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test("agents are listed most recently edited first", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const first = createAgent(VALID);
    vi.setSystemTime(2_000);
    const second = createAgent({ ...VALID, name: "Clinic" });
    expect((await listAgents()).map((a) => a.id)).toEqual([
      second.id,
      first.id,
    ]);

    vi.setSystemTime(3_000);
    updateAgent(first.id, { ...VALID, name: "Renamed" });
    expect((await listAgents()).map((a) => a.id)).toEqual([
      first.id,
      second.id,
    ]);
    expect((await getAgent(first.id))?.config.name).toBe("Renamed");
  });

  test("updating an unknown agent changes nothing", () => {
    expect(updateAgent("missing", VALID)).toBeUndefined();
  });
});

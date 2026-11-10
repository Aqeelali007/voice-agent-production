import { expect, test, vi } from "vitest";

import { createAgent, getAgent, listAgents } from "@/server/agents";
import { configFixture } from "@/test/setup";

import { saveAgent, type SaveState } from "./actions";

vi.mock("next/cache", () => ({ refresh: vi.fn() })); // only works inside a real request

const VALID = configFixture("valid/restaurant-booking-telugu.json");
const IDLE: SaveState = { status: "idle" };

test("invalid input is not saved and comes back with field errors", async () => {
  expect(await saveAgent(null, IDLE, { ...VALID, greeting: "" })).toEqual({
    status: "invalid",
    errors: { greeting: "Required" },
  });
  expect(await listAgents()).toEqual([]);
});

test("a voice that isn't in the voice library is refused", async () => {
  const input = { ...VALID, voice: { provider: "cartesia", voice_id: "nope" } };
  expect(await saveAgent(null, IDLE, input)).toEqual({
    status: "invalid",
    errors: { voice: "Pick a voice from the voice library." },
  });
});

test("a new agent is created, then opened", async () => {
  await expect(saveAgent(null, IDLE, VALID)).rejects.toMatchObject({
    digest: expect.stringMatching(
      /^NEXT_REDIRECT;\w+;\/agents\/[0-9a-f-]{36};/,
    ),
  });
  expect((await listAgents()).map((a) => a.config)).toEqual([VALID]);
});

test("an existing agent is updated", async () => {
  const agent = createAgent(VALID);
  const renamed = { ...VALID, name: "Renamed" };
  expect(await saveAgent(agent.id, IDLE, renamed)).toEqual({ status: "saved" });
  expect((await getAgent(agent.id))?.config).toEqual(renamed);
});

test("saving a deleted agent fails instead of creating a new one", async () => {
  expect(await saveAgent("missing", IDLE, VALID)).toEqual({
    status: "failed",
    message: "This agent no longer exists.",
  });
});

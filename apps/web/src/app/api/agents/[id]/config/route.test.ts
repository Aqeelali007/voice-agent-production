import { expect, test } from "vitest";

import { db } from "@/db";
import { agents } from "@/db/schema/agents";
import { createAgent } from "@/server/agents";
import { configFixture } from "@/test/setup";

import { GET } from "./route";

const VALID = configFixture("valid/restaurant-booking-telugu.json");

function get(id: string) {
  return GET(new Request(`http://localhost/api/agents/${id}/config`), {
    params: Promise.resolve({ id }),
  });
}

test("returns the agent's config", async () => {
  const response = await get(createAgent(VALID).id);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(VALID);
});

test("404 for an unknown agent", async () => {
  expect((await get("missing")).status).toBe(404);
});

test("500 rather than hand the voice service a config it would reject", async () => {
  const broken = { ...VALID, language: "fr-FR" } as unknown as typeof VALID;
  const row = db.insert(agents).values({ config: broken }).returning().get();
  expect((await get(row.id)).status).toBe(500);
});

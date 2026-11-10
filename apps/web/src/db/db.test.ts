import { readFileSync } from "node:fs";

import type { AgentConfig } from "@voice/agent-config";
import Database from "better-sqlite3";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { expect, test } from "vitest";

import { agents } from "./schema/agents";

const FIXTURE = new URL(
  "../../../../packages/agent-config/fixtures/valid/restaurant-booking-telugu.json",
  import.meta.url,
);

test("the migrations build the schema the app queries", () => {
  const db = drizzle(new Database(":memory:"));
  migrate(db, { migrationsFolder: "drizzle" });
  const config: AgentConfig = JSON.parse(readFileSync(FIXTURE, "utf8"));

  const [saved] = db.insert(agents).values({ config }).returning().all();

  expect(saved.id).toMatch(/^[0-9a-f-]{36}$/);
  expect(saved.createdAt).toBeInstanceOf(Date);
  expect(saved.config).toEqual(config);
  expect(db.select().from(agents).where(eq(agents.id, saved.id)).get()).toEqual(
    saved,
  );
});

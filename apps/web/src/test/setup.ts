import { readFileSync } from "node:fs";

import type { AgentConfig } from "@voice/agent-config";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { vi } from "vitest";

import { db } from "@/db";

// connection() marks "render at request time" and throws outside a Next.js request; tests have none.
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: async () => {},
}));

// The same migrations the app runs, applied to this test file's in-memory database.
migrate(db, { migrationsFolder: "drizzle" });

/** A shared fixture from packages/agent-config, the same ones the voice service's tests use. */
export function configFixture(name: string): AgentConfig {
  const file = new URL(
    `../../../../packages/agent-config/fixtures/${name}`,
    import.meta.url,
  );
  return JSON.parse(readFileSync(file, "utf8"));
}

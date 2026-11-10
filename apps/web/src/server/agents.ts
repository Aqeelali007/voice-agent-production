import { AgentConfig } from "@voice/agent-config";
import { desc, eq } from "drizzle-orm";
import { connection } from "next/server";

import { db } from "@/db";
import { agents } from "@/db/schema/agents";

export type Agent = typeof agents.$inferSelect;

/** Validation messages keyed by field path: "name", "voice.voice_id", "flow.0.instruction". */
export type FieldErrors = Record<string, string>;

// Reads call connection() first: better-sqlite3 is synchronous, so without it Next.js would run the
// query once at build time and serve that result forever (Cache Components).

/** All agents, most recently edited first. */
export async function listAgents(): Promise<Agent[]> {
  await connection();
  return db.select().from(agents).orderBy(desc(agents.updatedAt)).all();
}

export async function getAgent(id: string): Promise<Agent | undefined> {
  await connection();
  return db.select().from(agents).where(eq(agents.id, id)).get();
}

export function createAgent(config: AgentConfig): Agent {
  return db.insert(agents).values({ config }).returning().get();
}

/** Undefined when there is no agent with this id. */
export function updateAgent(
  id: string,
  config: AgentConfig,
): Agent | undefined {
  return db
    .update(agents)
    .set({ config })
    .where(eq(agents.id, id))
    .returning()
    .get();
}

/** Checks input against the agent config contract (packages/agent-config), the same one the voice service uses. */
export function validateAgentConfig(
  input: unknown,
): { ok: true; config: AgentConfig } | { ok: false; errors: FieldErrors } {
  const result = AgentConfig.safeParse(input);
  if (result.success) return { ok: true, config: result.data };

  const errors: FieldErrors = {};
  for (const issue of result.error.issues) {
    const path = issue.path.join(".") || "form";
    const empty = issue.code === "too_small" && issue.origin === "string";
    errors[path] ??= empty ? "Required" : issue.message;
  }
  return { ok: false, errors };
}

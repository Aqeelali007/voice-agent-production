import type { AgentConfig } from "@voice/agent-config";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

/** One row per agent. `config` is the whole agent config the voice service runs (packages/agent-config). */
export const agents = sqliteTable("agents", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID()),
  config: text("config", { mode: "json" }).$type<AgentConfig>().notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date())
    .$onUpdateFn(() => new Date()),
});

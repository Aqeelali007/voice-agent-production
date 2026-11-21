import { boolean, jsonb, pgTable, timestamp, uuid } from "drizzle-orm/pg-core";

import type { ChatMessage } from "../../server/builder/model";
import type { Requirements } from "../../server/builder/schemas";
import { agents } from "./agents";
import { organizationId, orgIsolation } from "./org-scope";

/** The builder conversation for one agent, and the requirements gathered so far. */
export const builderSessions = pgTable(
  "builder_sessions",
  {
    agentId: uuid("agent_id")
      .primaryKey()
      .references(() => agents.id, { onDelete: "cascade" }),
    organizationId: organizationId(),
    messages: jsonb("messages").$type<ChatMessage[]>().notNull().default([]),
    requirements: jsonb("requirements").$type<Requirements>().notNull(),
    missing: jsonb("missing").$type<string[]>().notNull().default([]),
    ready: boolean("ready").notNull().default(false),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  () => [orgIsolation()],
);

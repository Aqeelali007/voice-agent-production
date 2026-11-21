import {
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

import { organizations } from "./auth";
import { orgIsolation } from "./org-scope";

/** A workspace's own settings: one row, once someone changes one. */
export const workspaceSettings = pgTable(
  "workspace_settings",
  {
    organizationId: uuid("organization_id")
      .primaryKey()
      .references(() => organizations.id, { onDelete: "cascade" }),
    callRetentionDays: integer("call_retention_days"), // null: kept until the workspace is deleted
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  () => [orgIsolation()],
);

/**
 * Rate-limit counters: hits per key (an action and a user) in fixed windows. Shared by every dashboard
 * process through Postgres, so a limit holds however many run. No workspace data, so no row-level security.
 */
export const rateLimits = pgTable(
  "rate_limits",
  {
    key: text("key").notNull(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    hits: integer("hits").notNull(),
  },
  (t) => [primaryKey({ columns: [t.key, t.windowStart] })],
);

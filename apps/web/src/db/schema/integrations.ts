import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

import { users } from "./auth";
import { organizationId, orgIsolation } from "./org-scope";

// An integration is one API endpoint an agent's tool calls: a REST API or a webhook. Its secret (a token
// or key) lives in integration_credentials, encrypted with CREDENTIALS_KEY, so listing integrations never
// loads it, and it's never sent to the browser or a prompt.

export const INTEGRATION_METHODS = ["GET", "POST"] as const;
export const INTEGRATION_AUTH = ["none", "bearer", "header"] as const;
export type IntegrationMethod = (typeof INTEGRATION_METHODS)[number];
export type IntegrationAuth = (typeof INTEGRATION_AUTH)[number];

export const integrations = pgTable(
  "integrations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: organizationId(),
    name: text("name").notNull(),
    method: text("method").$type<IntegrationMethod>().notNull(),
    url: text("url").notNull(),
    auth: text("auth").$type<IntegrationAuth>().notNull().default("none"),
    authHeader: text("auth_header"), // the header's name when auth is "header", e.g. X-API-Key
    lastTestAt: timestamp("last_test_at", { withTimezone: true }),
    lastTestOk: boolean("last_test_ok"),
    lastTestSummary: text("last_test_summary"),
    createdBy: uuid("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    check("integrations_method_known", sql`${t.method} in ('GET','POST')`),
    check(
      "integrations_auth_known",
      sql`${t.auth} in ('none','bearer','header')`,
    ),
    orgIsolation(),
  ],
);

export const integrationCredentials = pgTable(
  "integration_credentials",
  {
    integrationId: uuid("integration_id")
      .primaryKey()
      .references(() => integrations.id, { onDelete: "cascade" }),
    organizationId: organizationId(),
    secret: text("secret").notNull(), // AES-256-GCM: iv.tag.ciphertext, bound to the integration's id
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  () => [orgIsolation()],
);

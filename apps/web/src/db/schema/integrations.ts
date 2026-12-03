import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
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
export const INTEGRATION_CONNECTION_STATUSES = [
  "connected",
  "disconnected",
  "needs_reconnect",
  "error",
] as const;
export type IntegrationConnectionStatus =
  (typeof INTEGRATION_CONNECTION_STATUSES)[number];
export const INTEGRATION_CREDENTIAL_KINDS = [
  "custom_api_secret",
  "oauth_tokens",
  "static_token",
] as const;
export type IntegrationCredentialKind =
  (typeof INTEGRATION_CREDENTIAL_KINDS)[number];
export const INTEGRATION_CREDENTIAL_STATES = [
  "ready",
  "missing",
  "expired",
  "revoked",
  "invalid",
] as const;
export type IntegrationCredentialState =
  (typeof INTEGRATION_CREDENTIAL_STATES)[number];
export type IntegrationConnectionSettings = Record<
  string,
  string | number | boolean | null
>;

export const integrations = pgTable(
  "integrations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: organizationId(),
    name: text("name").notNull(),
    provider: text("provider").notNull().default("custom_api"),
    connectionStatus: text("connection_status")
      .$type<IntegrationConnectionStatus>()
      .notNull()
      .default("connected"),
    providerAccountId: text("provider_account_id"),
    grantedScopes: jsonb("granted_scopes")
      .$type<string[]>()
      .notNull()
      .default([]),
    connectionSettings: jsonb("connection_settings")
      .$type<IntegrationConnectionSettings>()
      .notNull()
      .default({}),
    lastConnectionCheckAt: timestamp("last_connection_check_at", {
      withTimezone: true,
    }),
    connectionErrorCode: text("connection_error_code"),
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
    uniqueIndex("integrations_org_id_provider_unique").on(
      t.organizationId,
      t.id,
      t.provider,
    ),
    uniqueIndex("integrations_org_native_provider_unique")
      .on(t.organizationId, t.provider)
      .where(sql`${t.provider} <> 'custom_api'`),
    check("integrations_method_known", sql`${t.method} in ('GET','POST')`),
    check(
      "integrations_auth_known",
      sql`${t.auth} in ('none','bearer','header')`,
    ),
    check(
      "integrations_connection_status_known",
      sql`${t.connectionStatus} in ('connected','disconnected','needs_reconnect','error')`,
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
    credentialKind: text("credential_kind")
      .$type<IntegrationCredentialKind>()
      .notNull()
      .default("custom_api_secret"),
    credentialState: text("credential_state")
      .$type<IntegrationCredentialState>()
      .notNull()
      .default("ready"),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    check(
      "integration_credentials_kind_known",
      sql`${t.credentialKind} in ('custom_api_secret','oauth_tokens','static_token')`,
    ),
    check(
      "integration_credentials_state_known",
      sql`${t.credentialState} in ('ready','missing','expired','revoked','invalid')`,
    ),
    orgIsolation(),
  ],
);

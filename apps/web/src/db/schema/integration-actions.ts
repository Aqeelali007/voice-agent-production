import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import { users } from "./auth";
import { agents, agentVersions } from "./agents";
import { integrations } from "./integrations";
import { organizationId, orgIsolation } from "./org-scope";

export const integrationOAuthStates = pgTable(
  "integration_oauth_states",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: organizationId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    stateHash: text("state_hash").notNull(),
    redirectUri: text("redirect_uri").notNull(),
    requestedScopes: jsonb("requested_scopes")
      .$type<string[]>()
      .notNull()
      .default([]),
    pkceVerifierSecret: text("pkce_verifier_secret").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("integration_oauth_states_hash_unique").on(t.stateHash),
    index("integration_oauth_states_expiry_idx").on(t.expiresAt),
    check(
      "integration_oauth_states_provider_known",
      sql`${t.provider} in ('google_calendar','google_sheets','zoho_crm')`,
    ),
    check(
      "integration_oauth_states_state_hash_sha256",
      sql`${t.stateHash} ~ '^[0-9a-f]{64}$'`,
    ),
    orgIsolation(),
  ],
);

/** A workspace's own OAuth app (client id + encrypted secret) for one provider; Zoho also keeps its data-centre region. */
export const integrationOAuthClients = pgTable(
  "integration_oauth_clients",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: organizationId(),
    provider: text("provider").notNull(),
    clientId: text("client_id").notNull(),
    clientSecret: text("client_secret").notNull(),
    region: text("region"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("integration_oauth_clients_org_provider_unique").on(
      t.organizationId,
      t.provider,
    ),
    check(
      "integration_oauth_clients_provider_known",
      sql`${t.provider} in ('google_calendar','google_sheets','zoho_crm')`,
    ),
    orgIsolation(),
  ],
);

export const agentActionGrants = pgTable(
  "agent_action_grants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: organizationId(),
    agentId: uuid("agent_id").notNull(),
    agentVersionId: uuid("agent_version_id").notNull(),
    integrationId: uuid("integration_id").notNull(),
    provider: text("provider").notNull(),
    actionId: text("action_id").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    grantedAt: timestamp("granted_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revocationReason: text("revocation_reason"),
  },
  (t) => [
    foreignKey({
      name: "agent_action_grants_org_agent_fk",
      columns: [t.organizationId, t.agentId],
      foreignColumns: [agents.organizationId, agents.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "agent_action_grants_org_agent_version_fk",
      columns: [t.organizationId, t.agentId, t.agentVersionId],
      foreignColumns: [
        agentVersions.organizationId,
        agentVersions.agentId,
        agentVersions.id,
      ],
    }).onDelete("cascade"),
    foreignKey({
      name: "agent_action_grants_org_integration_provider_fk",
      columns: [t.organizationId, t.integrationId, t.provider],
      foreignColumns: [
        integrations.organizationId,
        integrations.id,
        integrations.provider,
      ],
    }).onDelete("cascade"),
    uniqueIndex("agent_action_grants_assignment_unique").on(
      t.organizationId,
      t.agentId,
      t.agentVersionId,
      t.integrationId,
      t.provider,
      t.actionId,
    ),
    index("agent_action_grants_agent_version_idx").on(
      t.organizationId,
      t.agentId,
      t.agentVersionId,
    ),
    check(
      "agent_action_grants_action_nonempty",
      sql`length(trim(${t.actionId})) > 0`,
    ),
    check(
      "agent_action_grants_revocation_complete",
      sql`${t.revokedAt} is null or (${t.enabled} = false and ${t.revocationReason} is not null)`,
    ),
    orgIsolation(),
  ],
);

export const INTEGRATION_EXECUTION_STATUSES = [
  "in_progress",
  "success",
  "failed",
  "rejected",
  "unknown",
] as const;
export type IntegrationExecutionStatus =
  (typeof INTEGRATION_EXECUTION_STATUSES)[number];
export type NormalizedIntegrationResult = {
  ok: boolean;
  retryable?: boolean;
  status?: number;
  ms: number;
  body?: unknown;
  error?: string;
  /** Set when the caller agreed first (caller_confirmation actions): the proposal and when. */
  confirmation?: { proposalId: string; at: string };
};

/**
 * Durable, tenant-scoped execution metadata. A trigger validates current relationships on insert
 * and relationship-column updates. Related entity ids are intentionally not foreign keys so history
 * survives their later deletion.
 * It contains hashes, bounded diagnostics, and a bounded sanitized result: never request payloads,
 * provider headers, or credentials.
 */
export const integrationExecutions = pgTable(
  "integration_executions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: organizationId(),
    integrationId: uuid("integration_id").notNull(),
    provider: text("provider").notNull(),
    actionId: text("action_id").notNull(),
    actionVersion: text("action_version").notNull(),
    agentId: uuid("agent_id").notNull(),
    agentVersionId: uuid("agent_version_id").notNull(),
    callId: uuid("call_id").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    payloadHash: text("payload_hash").notNull(),
    status: text("status")
      .$type<IntegrationExecutionStatus>()
      .notNull()
      .default("in_progress"),
    startedAt: timestamp("started_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    durationMs: integer("duration_ms"),
    retryCount: integer("retry_count").notNull().default(0),
    providerReference: text("provider_reference"),
    diagnosticCode: text("diagnostic_code"),
    diagnosticSummary: text("diagnostic_summary"),
    normalizedResult:
      jsonb("normalized_result").$type<NormalizedIntegrationResult>(),
  },
  (t) => [
    uniqueIndex("integration_executions_org_idempotency_unique").on(
      t.organizationId,
      t.idempotencyKey,
    ),
    index("integration_executions_org_started_idx").on(
      t.organizationId,
      t.startedAt,
    ),
    index("integration_executions_connection_idx").on(
      t.organizationId,
      t.integrationId,
      t.startedAt,
    ),
    check(
      "integration_executions_status_known",
      sql`${t.status} in ('in_progress','success','failed','rejected','unknown')`,
    ),
    check(
      "integration_executions_payload_hash_sha256",
      sql`${t.payloadHash} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "integration_executions_duration_nonnegative",
      sql`${t.durationMs} is null or ${t.durationMs} >= 0`,
    ),
    check(
      "integration_executions_retries_nonnegative",
      sql`${t.retryCount} >= 0`,
    ),
    check(
      "integration_executions_diagnostic_bounded",
      sql`${t.diagnosticSummary} is null or length(${t.diagnosticSummary}) <= 1000`,
    ),
    check(
      "integration_executions_result_bounded",
      sql`${t.normalizedResult} is null or octet_length(${t.normalizedResult}::text) <= 4096`,
    ),
    orgIsolation(),
  ],
);

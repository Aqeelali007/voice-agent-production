import type { AgentSpec } from "@voice/agent-config";
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import type { AgentStatus } from "../../server/agents/lifecycle";
import { users } from "./auth";
import { organizationId, orgIsolation } from "./org-scope";

/** An agent's identity and status. What it does lives in its versions. */
export const agents = pgTable(
  "agents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: organizationId(),
    name: text("name").notNull(),
    type: text("type"), // AgentSpec agent.type, once the builder knows it
    description: text("description"),
    status: text("status").$type<AgentStatus>().notNull().default("DRAFT"),
    statusReason: text("status_reason"), // why it FAILED or is DEGRADED
    draftVersionId: uuid("draft_version_id").references(
      (): AnyPgColumn => agentVersions.id,
      { onDelete: "set null" },
    ),
    deployedVersionId: uuid("deployed_version_id").references(
      (): AnyPgColumn => agentVersions.id,
      { onDelete: "set null" },
    ),
    createdBy: uuid("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex("agents_org_id_unique").on(t.organizationId, t.id),
    index("agents_org_status_idx").on(t.organizationId, t.status),
    check(
      "agents_status_known",
      sql`${t.status} in ('DRAFT','CONFIGURING','READY_FOR_REVIEW','APPROVED','PROVISIONING','OFFLINE','DEPLOYMENT_PENDING','ONLINE','DEGRADED','FAILED','ARCHIVED')`,
    ),
    orgIsolation(),
  ],
);

/**
 * Numbered versions of an agent's spec. Drafts can change; once approved a version is frozen (a
 * trigger refuses any UPDATE), so calls that started on it keep exactly what was approved.
 * created_by and approved_by are plain ids, not foreign keys: approval records must outlive users.
 */
export const agentVersions = pgTable(
  "agent_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: organizationId(),
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    state: text("state")
      .$type<"draft" | "approved">()
      .notNull()
      .default("draft"),
    spec: jsonb("spec").$type<AgentSpec>(), // null until the builder designs it
    specHash: text("spec_hash"),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    approvedBy: uuid("approved_by"),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("agent_versions_org_agent_id_unique").on(
      t.organizationId,
      t.agentId,
      t.id,
    ),
    uniqueIndex("agent_versions_agent_number_unique").on(t.agentId, t.number),
    check(
      "agent_versions_state_known",
      sql`${t.state} in ('draft','approved')`,
    ),
    check(
      "agent_versions_approval_complete",
      sql`${t.state} = 'draft' or (${t.spec} is not null and ${t.specHash} is not null and ${t.approvedBy} is not null and ${t.approvedAt} is not null)`,
    ),
    orgIsolation(),
  ],
);

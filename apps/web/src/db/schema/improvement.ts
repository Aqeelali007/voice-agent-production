import { sql } from "drizzle-orm";
import {
  boolean,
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

import type { CommitmentType } from "../../lib/improvements";
import type { RubricVerdict } from "../../lib/quality";
import type { StoredAnalysis } from "../../server/builder/schemas";
import { agents } from "./agents";
import { users } from "./auth";
import { calls } from "./calls";
import { organizationId, orgIsolation } from "./org-scope";

// The Improvement Center (new_features.md Part 3 and 9.3): each finished call checked once, recurring issues
// turned into recommendations a person approves, and what the agent promised callers. Analyses and promises go
// with their call (retention, deletion). A recommendation is model-written from masked quotes and outlives the calls
// it came from; its supporting calls are looked up live, so deleted calls drop out of its evidence.

export type AnalysisStatus = "pending" | "done" | "failed";

/** One flow step's text, or a new rule; `before` is the text it replaces, checked when it's applied. */
export type Change =
  | {
      kind: "node_text";
      node_id: string;
      field: "say" | "instructions";
      before: string | null;
      after: string;
    }
  | { kind: "guardrail"; after: string };

export const callAnalyses = pgTable(
  "call_analyses",
  {
    callId: uuid("call_id")
      .primaryKey()
      .references(() => calls.id, { onDelete: "cascade" }),
    organizationId: organizationId(),
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    status: text("status").$type<AnalysisStatus>().notNull(),
    result: jsonb("result").$type<StoredAnalysis>(),
    // The AI's quality verdicts (lib/quality.ts); null for analyses from before them.
    evaluation: jsonb("evaluation").$type<RubricVerdict[]>(),
    error: text("error"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("call_analyses_agent_idx").on(t.agentId),
    check(
      "call_analyses_status_known",
      sql`${t.status} in ('pending','done','failed')`,
    ),
    orgIsolation(),
  ],
);

export type RecommendationStatus = "open" | "approved" | "rejected";

export const recommendations = pgTable(
  "recommendations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: organizationId(),
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    key: text("key").notNull(), // the issue kind and flow step it answers: "missing_knowledge:greeting"
    title: text("title").notNull(),
    why: text("why").notNull(),
    impact: text("impact").notNull(),
    risks: text("risks").notNull(),
    change: jsonb("change").$type<Change>().notNull(),
    status: text("status")
      .$type<RecommendationStatus>()
      .notNull()
      .default("open"),
    snoozedUntil: timestamp("snoozed_until", { withTimezone: true }),
    decidedBy: uuid("decided_by"), // a plain id, like a version's approved_by: the record outlives the user
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    appliedVersion: integer("applied_version"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("recommendations_agent_key_idx").on(t.agentId, t.key),
    check(
      "recommendations_status_known",
      sql`${t.status} in ('open','approved','rejected')`,
    ),
    orgIsolation(),
  ],
);

export type CommitmentStatus = "open" | "done" | "failed";

export const callCommitments = pgTable(
  "call_commitments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: organizationId(),
    callId: uuid("call_id")
      .notNull()
      .references(() => calls.id, { onDelete: "cascade" }),
    type: text("type").$type<CommitmentType>().notNull(),
    description: text("description").notNull(),
    // shortcut: free text as said in the call ("tomorrow evening"); parse it into a time once reminders exist.
    due: text("due"),
    status: text("status").$type<CommitmentStatus>().notNull().default("open"),
    failureReason: text("failure_reason"),
    retryEligible: boolean("retry_eligible").notNull().default(false),
    responsibleUserId: uuid("responsible_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("call_commitments_call_idx").on(t.callId),
    index("call_commitments_org_status_idx").on(t.organizationId, t.status),
    check(
      "call_commitments_status_known",
      sql`${t.status} in ('open','done','failed')`,
    ),
    orgIsolation(),
  ],
);

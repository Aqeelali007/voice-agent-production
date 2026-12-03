import type { AgentSpec, Language } from "@voice/agent-config";
import { sql } from "drizzle-orm";
import {
  check,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

import type { Answers, GeneratedAgent } from "../../server/builder/schemas";
import { users } from "./auth";
import { organizationId, orgIsolation } from "./org-scope";

/**
 * A new agent being made at /agents/new: what the owner asked for, the one AI response, and their answers
 * and prompt edit (src/server/creation/). The browser chooses the id, so the key includes the member who
 * started it: an id someone else uses is simply unused, and nobody can tell that it exists.
 */
export const creationSessions = pgTable(
  "creation_sessions",
  {
    organizationId: organizationId(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    id: uuid("id").notNull(),
    revision: integer("revision").notNull().default(1), // up by one with every change
    status: text("status")
      .$type<"generating" | "failed" | "ready" | "created">()
      .notNull(),
    type: text("type").$type<AgentSpec["agent"]["type"]>(),
    description: text("description").notNull(),
    language: text("language").$type<Language>(), // null: not sure yet
    runId: uuid("run_id").notNull(), // the latest generation; only its result is kept
    runStartedAt: timestamp("run_started_at", { withTimezone: true }).notNull(),
    error: text("error"), // why it failed, in words for the owner
    response: jsonb("response").$type<GeneratedAgent>(),
    answers: jsonb("answers").$type<Answers>().notNull().default({}),
    position: integer("position").notNull().default(0), // 0: the description; then each question; then the review
    promptEdit: text("prompt_edit"), // null: the AI's version
    promptBase: text("prompt_base"), // SHA-256 of the AI's version when the edit began
    agentId: uuid("agent_id"), // a plain id: if its agent is ever removed, this still can't create another
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    primaryKey({ columns: [t.organizationId, t.createdBy, t.id] }),
    check(
      "creation_sessions_status_known",
      sql`${t.status} in ('generating','failed','ready','created')`,
    ),
    check(
      "creation_sessions_created_with_agent",
      sql`(${t.status} = 'created') = (${t.agentId} is not null)`,
    ),
    check(
      "creation_sessions_response_kept",
      sql`(${t.status} in ('ready','created')) = (${t.response} is not null)`,
    ),
    orgIsolation(),
  ],
);

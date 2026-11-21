import {
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

import type { CallEvent } from "../../lib/call-events";
import { agents, agentVersions } from "./agents";
import { users } from "./auth";
import { organizationId, orgIsolation } from "./org-scope";

// Scenario tests: every test scenario of an agent version, played as a text call by the voice runtime and
// judged (src/server/scenarios/). A run keeps each scenario's call events and verdict; a critical failure
// blocks review.

export type Verdict = "pass" | "fail" | "critical" | "error";
export type ScenarioResult = {
  name: string;
  caller: string;
  expect: string;
  verdict: Verdict;
  reason: string; // the judge's, or why the scenario couldn't run
  suggestion?: string; // the judge's fix for a failed one; none in older runs
  events: CallEvent[];
  endedBy?: "agent" | "caller" | "turn_limit";
};

export const scenarioRuns = pgTable(
  "scenario_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: organizationId(),
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    versionId: uuid("version_id")
      .notNull()
      .references(() => agentVersions.id, { onDelete: "cascade" }),
    specHash: text("spec_hash").notNull(), // the spec it tested: a draft edited since has another hash
    results: jsonb("results").$type<ScenarioResult[]>().notNull(),
    createdBy: uuid("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("scenario_runs_version_idx").on(t.versionId, t.createdAt),
    orgIsolation(),
  ],
);

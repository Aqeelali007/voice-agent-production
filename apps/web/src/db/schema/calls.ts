import { sql } from "drizzle-orm";
import {
  check,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import type { CallEvent, CallOutcome } from "../../lib/call-events";
import { agents, agentVersions } from "./agents";
import { users } from "./auth";
import { organizationId, orgIsolation } from "./org-scope";

// Call history: every call as the voice runtime reports it (/api/runtime/call). A row when the call starts,
// completed when it ends with what happened in it, in order. The call's id is its session's id, so one session
// is one call. Events are kept with the call, like a scenario run's.

export type CallStatus = "in_progress" | "ended" | "failed";
/** Each caller turn's milliseconds after the caller stopped speaking (services/voice/voice/metrics.py). */
export type TurnLatencyTrace = {
  vad_stop: number | null;
  stt_partial: number | null;
  stt_final: number;
  turn_complete: number | null;
  user_turn_end: number | null;
  llm_requests: {
    start: number;
    first_output?: number | null;
    provider_ttft?: number | null;
    first_token: number | null;
    ttft: number | null;
  }[];
  functions: {
    name: string;
    start: number;
    end: number | null;
    duration: number | null;
  }[];
  tts_first_byte: number | null;
  audio_out: number | null;
};
export type TurnLatency = {
  stt_final: number;
  llm_first_token: number | null;
  tts_first_byte: number | null;
  audio_out: number | null;
  turn_type?: "plain" | "tool";
  trace?: TurnLatencyTrace;
};

export const calls = pgTable(
  "calls",
  {
    id: uuid("id").primaryKey(), // the session token's sid
    organizationId: organizationId(),
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    versionId: uuid("version_id")
      .notNull()
      .references(() => agentVersions.id, { onDelete: "cascade" }),
    channel: text("channel")
      .$type<"browser" | "phone">()
      .notNull()
      .default("browser"),
    direction: text("direction").$type<"inbound" | "outbound">(), // phone calls only
    caller: text("caller"), // phone calls: the caller's last 4 digits, "••••1234"; never the full number
    callerKey: text("caller_key"), // keyed hash of the caller's number (telephony/caller-key.ts); never the number
    providerCallId: text("provider_call_id"), // the phone provider's call id (Vobiz CallUUID)
    carrier: text("carrier").$type<"voicelink">(), // a phone call's carrier; null: Vobiz
    transfer: jsonb("transfer").$type<Record<string, unknown>>(), // a phone call's transfer to a person
    connectedAt: timestamp("connected_at", { withTimezone: true }), // a phone call's runtime session first connected
    mode: text("mode").$type<"voice" | "text">().notNull(),
    userId: uuid("user_id").references(() => users.id, {
      onDelete: "set null",
    }), // who made a test call from the dashboard
    status: text("status").$type<CallStatus>().notNull().default("in_progress"),
    startedAt: timestamp("started_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    language: text("language"),
    outcome: text("outcome").$type<CallOutcome>(), // null: the caller left before the flow's end
    collected: jsonb("collected").$type<Record<string, unknown>>(),
    events: jsonb("events").$type<CallEvent[]>(),
    latency: jsonb("latency").$type<TurnLatency[]>(),
    summary: text("summary"),
    failureReason: text("failure_reason"),
  },
  (t) => [
    index("calls_org_started_idx").on(t.organizationId, t.startedAt),
    index("calls_agent_started_idx").on(t.agentId, t.startedAt),
    // a replayed answer webhook can't start a second call
    uniqueIndex("calls_channel_provider_call_unique").on(
      t.channel,
      t.providerCallId,
    ),
    check(
      "calls_direction_known",
      sql`${t.direction} is null or ${t.direction} in ('inbound','outbound')`,
    ),
    check(
      "calls_carrier_known",
      sql`${t.carrier} is null or ${t.carrier} = 'voicelink'`,
    ),
    check(
      "calls_status_known",
      sql`${t.status} in ('in_progress','ended','failed')`,
    ),
    orgIsolation(),
  ],
);

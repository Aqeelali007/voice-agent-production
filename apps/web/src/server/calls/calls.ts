import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";

import {
  agents,
  agentVersions,
  type CallStatus,
  calls,
  users,
} from "@/db/schema";
import type { CallEvent, CallOutcome } from "@/lib/call-events";
import {
  BuilderError,
  builderConfigured,
  summarizeCall,
} from "@/server/builder/model";
import {
  type CallFilters,
  callsWhere,
  LANGUAGE_CODE,
} from "@/server/calls/filters";
import type { Session } from "@/server/runtime/session";
import { type OrgScope, withOrg } from "@/server/tenancy";
import { purgeExpiredCalls } from "@/server/workspace";

// Call history (SPEC-platform.md, data model): the voice runtime reports each call when it starts and when it
// ends (/api/runtime/call), always inside the call session's own workspace; the dashboard lists and shows them.

const MOST = 5000; // events or turns one call may report

/** What the runtime reports; checked, since it crosses a service boundary. */
export const CallStart = z.object({ mode: z.enum(["voice", "text"]) });
export const CallEnd = z.object({
  status: z.enum(["ended", "failed"]),
  language: z.string().regex(LANGUAGE_CODE).nullable(),
  outcome: z.enum(["ended", "handoff", "time_limit"]).nullable(),
  collected: z.record(z.string(), z.unknown()),
  events: z.array(z.looseObject({ type: z.string().max(40) })).max(MOST),
  latency: z
    .array(
      z.object({
        stt_final: z.number(),
        llm_first_token: z.number().nullable(),
        tts_first_byte: z.number().nullable(),
        audio_out: z.number().nullable(),
        turn_type: z.enum(["plain", "tool"]).optional(),
        trace: z
          .object({
            vad_stop: z.number().nullable(),
            stt_partial: z.number().nullable(),
            stt_final: z.number(),
            turn_complete: z.number().nullable(),
            user_turn_end: z.number().nullable(),
            llm_requests: z
              .array(
                z.object({
                  start: z.number(),
                  first_output: z.number().nullable().optional(),
                  provider_ttft: z.number().nullable().optional(),
                  first_token: z.number().nullable(),
                  ttft: z.number().nullable(),
                }),
              )
              .max(50),
            functions: z
              .array(
                z.object({
                  name: z.string().max(100),
                  start: z.number(),
                  end: z.number().nullable(),
                  duration: z.number().nullable(),
                }),
              )
              .max(50),
            tts_first_byte: z.number().nullable(),
            audio_out: z.number().nullable(),
          })
          .optional(),
      }),
    )
    .max(MOST),
  failure_reason: z.string().max(2000).nullable(),
});

/**
 * The call starts: its row, once. The session is the call. Returns when it started (on a reconnect, the first
 * connection's), so the runtime's time limit isn't started afresh; undefined if it isn't this workspace's.
 */
export function startCall(
  session: Session,
  { mode }: z.infer<typeof CallStart>,
) {
  return withOrg(session.org, async (tx) => {
    await tx
      .insert(calls)
      .values({
        id: session.sid,
        organizationId: session.org,
        agentId: session.agent,
        versionId: session.version,
        // shortcut: every session is a browser test call until the phone line (9.3) brings its own channel.
        channel: "browser",
        mode,
        userId: session.user,
      })
      .onConflictDoNothing();
    const [row] = await tx
      .select({ startedAt: calls.startedAt })
      .from(calls)
      .where(eq(calls.id, session.sid));
    return row?.startedAt;
  });
}

/** The call ends with what happened in it; false if it wasn't in progress. */
export async function endCall(session: Session, end: z.infer<typeof CallEnd>) {
  const [row] = await withOrg(session.org, (tx) =>
    tx
      .update(calls)
      .set({
        status: end.status,
        endedAt: new Date(),
        language: end.language,
        outcome: end.outcome,
        collected: end.collected,
        events: end.events as CallEvent[],
        latency: end.latency,
        failureReason: end.failure_reason,
      })
      .where(and(eq(calls.id, session.sid), eq(calls.status, "in_progress")))
      .returning({ id: calls.id }),
  );
  if (row) await purgeExpiredCalls(session.org); // the workspace's retention, as calls come in
  return Boolean(row);
}

/**
 * The call's summary, when its agent's design has a summary step after the call and the caller said something.
 * A model call (the dashboard's AI provider); a failure leaves the call without one.
 */
export async function summarize(session: Session) {
  const [row] = await withOrg(session.org, (tx) =>
    tx
      .select({ events: calls.events, spec: agentVersions.spec })
      .from(calls)
      .innerJoin(agentVersions, eq(agentVersions.id, calls.versionId))
      .where(eq(calls.id, session.sid)),
  );
  const note = row?.spec?.post_call_actions.find(
    (a) => a.type === "summary",
  )?.description;
  const heard = row?.events?.some((e) => e.type === "heard");
  if (!row?.spec || !row.events || !note || !heard || !builderConfigured())
    return;
  try {
    const { summary } = await summarizeCall(row.spec, note, row.events);
    await withOrg(session.org, (tx) =>
      tx.update(calls).set({ summary }).where(eq(calls.id, session.sid)),
    );
  } catch (error) {
    if (!(error instanceof BuilderError)) throw error;
    console.warn(`call ${session.sid}: no summary: ${error.message}`);
  }
}

const summaryColumns = {
  id: calls.id,
  agentId: calls.agentId,
  agent: agents.name,
  version: agentVersions.number,
  user: users.name,
  channel: calls.channel,
  mode: calls.mode,
  status: calls.status,
  outcome: calls.outcome,
  language: calls.language,
  startedAt: calls.startedAt,
  endedAt: calls.endedAt,
};

export const CALL_LIST_LIMIT = 100;

/** The workspace's newest calls that match `filters` (checked with CallFilters), each with how many match in all. */
// shortcut: the newest 100; page through them once workspaces have more.
export function listCalls(scope: OrgScope, filters: CallFilters = {}) {
  return withOrg(scope.organizationId, (tx) =>
    tx
      .select({
        ...summaryColumns,
        matching: sql<number>`count(*) over ()`.mapWith(Number), // before the limit
      })
      .from(calls)
      .innerJoin(agents, eq(agents.id, calls.agentId))
      .innerJoin(agentVersions, eq(agentVersions.id, calls.versionId))
      .leftJoin(users, eq(users.id, calls.userId))
      .where(callsWhere(filters))
      .orderBy(desc(calls.startedAt))
      .limit(CALL_LIST_LIMIT),
  );
}

/** One call with everything that happened in it, or undefined if it isn't in this workspace. */
export async function getCall(scope: OrgScope, id: string) {
  const [row] = await withOrg(scope.organizationId, (tx) =>
    tx
      .select({
        ...summaryColumns,
        collected: calls.collected,
        events: calls.events,
        latency: calls.latency,
        summary: calls.summary,
        failureReason: calls.failureReason,
      })
      .from(calls)
      .innerJoin(agents, eq(agents.id, calls.agentId))
      .innerJoin(agentVersions, eq(agentVersions.id, calls.versionId))
      .leftJoin(users, eq(users.id, calls.userId))
      .where(eq(calls.id, id)),
  );
  return row;
}

const STALE_MS = 2 * 60 * 60 * 1000; // a call still "in progress" after this never reported its end

/** How the call went, in words. */
export function callResult(call: {
  status: CallStatus;
  outcome: CallOutcome | null;
  startedAt: Date;
}) {
  if (call.status === "failed") return "Failed";
  if (call.status === "in_progress")
    return Date.now() - call.startedAt.getTime() > STALE_MS
      ? "Didn't report its end"
      : "In progress";
  if (call.outcome === "handoff") return "Handed to a person";
  if (call.outcome === "time_limit") return "Reached its time limit";
  return call.outcome === "ended" ? "Ended by the agent" : "Caller left";
}

/** "Test call, typed" for a call from the dashboard's test console. */
export const callKind = (call: { channel: string; mode: string }) =>
  call.channel === "phone"
    ? "Phone call"
    : `Test call, ${call.mode === "text" ? "typed" : "by voice"}`;

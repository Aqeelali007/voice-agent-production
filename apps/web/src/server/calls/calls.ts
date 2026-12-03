import { desc, eq, sql } from "drizzle-orm";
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
import { phoneSessionSeconds, type Session } from "@/server/runtime/session";
import {
  chargeCallMinutes,
  connectionFromReport,
} from "@/server/telephony/call-minutes";
import {
  settled,
  type TransferRecord,
  withTransferOutcome,
} from "@/server/telephony/transfer-record";
import { type OrgScope, withOrg } from "@/server/tenancy";
import { purgeExpiredCalls } from "@/server/workspace";

// Call history (SPEC-platform.md, data model): the voice runtime reports each call when it starts and when it
// ends (/api/runtime/call), always inside the call session's own workspace; the dashboard lists and shows them.

const MOST = 5000; // events or turns one call may report

/** What the runtime reports; checked, since it crosses a service boundary. */
export const CallStart = z.object({
  mode: z.enum(["voice", "text"]),
  channel: z.enum(["browser", "phone"]).optional(), // checked against the token's, which decides
});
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
  // Phone sessions only: how long this one was connected, in case its start report was lost. No session can report
  // after its token expires, so it's never longer than the longest token.
  connected_seconds: z.number().min(0).max(phoneSessionSeconds()).optional(),
});

/**
 * The call starts: its row, once. The session is the call. Returns when its time limit starts, so the runtime's
 * limit isn't started afresh on a reconnect: a browser call's start; a phone call's first connection (never its
 * placing, which includes the ringing); undefined if it isn't this workspace's, or it's a phone call that's no longer
 * in progress (a late report never adds a connection); null, with nothing recorded, when the runtime's channel isn't
 * the token's (a phone token must say "phone"). A phone call is marked connected, so a retried answer no longer
 * hands out a new token for it. The later session of a transferred call leaves a missing connection to the first
 * one's end report, if that can still come (connectionFromReport); until then its limit counts from the transfer's
 * request.
 */
export async function startCall(
  session: Session,
  { mode, channel }: z.infer<typeof CallStart>,
) {
  const own = session.channel ?? "browser";
  if ((channel ?? "browser") !== own) return null;
  return withOrg(session.org, async (tx) => {
    await tx
      .insert(calls)
      .values({
        id: session.sid,
        organizationId: session.org,
        agentId: session.agent,
        versionId: session.version,
        channel: own,
        mode,
        userId: own === "phone" ? null : session.user, // a phone call's row came from its answer
      })
      .onConflictDoNothing(); // a phone call's row, or a reconnect's: the call already started
    const [row] = await tx
      .select({
        startedAt: calls.startedAt,
        connectedAt: calls.connectedAt,
        status: calls.status,
        transfer: calls.transfer,
      })
      .from(calls)
      .where(eq(calls.id, session.sid))
      .for("update"); // so a phone call can't finish between this check and the update
    if (own === "phone") {
      if (row?.status !== "in_progress") return undefined;
      const transfer = row.transfer as TransferRecord | null;
      // A placed call's row is made when it's placed, so its startedAt includes the ringing: the limit counts from
      // the connection. A later session that can't know it (the first session's report is pending, or lost) uses the
      // transfer's request, which the first session made while connected: never before it, so never early.
      const first =
        row.connectedAt ??
        (session.resume && transfer ? new Date(transfer.started_at) : null);
      const [saved] =
        !session.resume || transfer?.first_reported
          ? await tx
              .update(calls)
              .set({ connectedAt: sql`coalesce(${calls.connectedAt}, now())` })
              .where(eq(calls.id, session.sid))
              .returning({ connectedAt: calls.connectedAt })
          : [];
      return first ?? saved?.connectedAt ?? new Date();
    }
    return row?.startedAt;
  });
}

/**
 * The call ends with what happened in it; false if it wasn't in progress, or this session already reported. A
 * phone call Vobiz already reported hung up still takes the runtime's report, once.
 *
 * A phone call that started a transfer (telephony/transfer.ts) can have two sessions: the first, until the transfer,
 * and, when the transfer failed, the agent's again (its token says `resume`). Their reports are kept in that order
 * whichever arrives first, each once; the later session says how the call ended. While a person has the call, is
 * being dialled, or the agent has it back, the first session's report doesn't end it: Vobiz's hangup callback, or
 * the later session's report, does.
 *
 * If a phone call's start report was lost, its connection is worked out from the report's connected_seconds
 * (connectionFromReport). A call that already ended uncharged is then charged, up to that end, which never moves.
 * If it wasn't, a phone call that never started a transfer ends at the earlier of now and its connection plus
 * connected_seconds, so a late report doesn't add time. A transfer still dialing past its deadline has failed.
 */
export async function endCall(session: Session, end: z.infer<typeof CallEnd>) {
  const ended = await withOrg(session.org, async (tx) => {
    const [row] = await tx
      .select({
        status: calls.status,
        channel: calls.channel,
        startedAt: calls.startedAt,
        connectedAt: calls.connectedAt,
        endedAt: calls.endedAt,
        collected: calls.collected,
        events: calls.events,
        latency: calls.latency,
        transfer: calls.transfer,
      })
      .from(calls)
      .where(eq(calls.id, session.sid))
      .for("update");
    if (!row) return false;
    const live = row.status === "in_progress";
    const saved = row.transfer as TransferRecord | null;
    const transfer = saved && settled(saved); // one still dialing past its deadline has failed (saved with the report)
    const events = end.events as CallEvent[];
    const said = { language: end.language, failureReason: end.failure_reason };
    const now = new Date();
    // A live phone call's first session, with no transfer ever, was connected for connected_seconds from its
    // recorded connection (saved after the real one, so never before the real end): the call ended by then, whatever
    // delay the report had. A connected call lasted some time, so it never counts as zero.
    const connected =
      live &&
      !saved &&
      !session.resume &&
      row.channel === "phone" &&
      session.channel === "phone" &&
      row.connectedAt &&
      end.connected_seconds !== undefined &&
      end.connected_seconds >= 0 &&
      Number.isFinite(end.connected_seconds)
        ? row.connectedAt.getTime() +
          Math.max(1, Math.floor(end.connected_seconds * 1000))
        : Infinity;
    const ending = {
      status: end.status,
      // A call that already ended keeps its end: with no connection recorded, it's what it may still be charged to.
      endedAt:
        (!live && row.endedAt) || new Date(Math.min(now.getTime(), connected)),
      outcome: end.outcome,
    };
    /** When the call connected, if its start report was lost and this report says. */
    const lostConnection = async () => {
      if (
        row.connectedAt ||
        end.connected_seconds === undefined ||
        row.channel !== "phone" ||
        session.channel !== "phone"
      )
        return null;
      const [version] = await tx
        .select({ spec: agentVersions.spec })
        .from(agentVersions)
        .where(eq(agentVersions.id, session.version));
      const lasts = phoneSessionSeconds(version?.spec?.call_limit?.max_seconds);
      return connectionFromReport(end.connected_seconds, {
        startedAt: row.startedAt,
        endedAt: ending.endedAt,
        transfer,
        tokenAt: (session.exp - lasts + 1) * 1000, // exp is in whole seconds, rounded down
        later: session.resume !== undefined,
      });
    };
    // The call is finalised here when this report moves it out of in_progress (else Vobiz's hangup did, and
    // charged it, unless its connection is only known now): its minutes are charged then, once, in the same
    // transaction.
    const update = async (set: Partial<typeof calls.$inferInsert>) => {
      const found = await lostConnection();
      await tx
        .update(calls)
        .set(found ? { ...set, connectedAt: found } : set)
        .where(eq(calls.id, session.sid));
      if (live ? set.status : found)
        await chargeCallMinutes(
          tx,
          session.org,
          {
            id: session.sid,
            channel: row.channel,
            connectedAt: row.connectedAt ?? found,
          },
          ending.endedAt,
        );
    };

    if (session.resume === "transfer_failed") {
      // The later session. If the first hasn't reported yet, its report goes in front when it does.
      if (!transfer?.resumed || transfer.merged) return false;
      await update({
        ...said,
        ...ending,
        collected: { ...row.collected, ...end.collected },
        events: [...(row.events ?? []), ...events],
        latency: [...(row.latency ?? []), ...end.latency],
        transfer: { ...transfer, merged: true },
      });
      return true;
    }
    if (transfer && row.channel === "phone") {
      // The first session of a call that started a transfer.
      if (transfer.first_reported) return false;
      const later = transfer.merged; // the agent's later session reported first
      const handedOn =
        transfer.state === "dialing" ||
        transfer.state === "answered" ||
        Boolean(transfer.resumed);
      await update({
        ...(later ? {} : said),
        ...(handedOn ? (later ? {} : { outcome: end.outcome }) : ending),
        collected: later
          ? { ...end.collected, ...row.collected }
          : end.collected,
        events: [
          ...withTransferOutcome(events, transfer),
          ...(later ? (row.events ?? []) : []),
        ],
        latency: [...end.latency, ...(later ? (row.latency ?? []) : [])],
        transfer: { ...transfer, first_reported: true },
      });
      return true;
    }
    if (
      row.status !== "in_progress" &&
      !(row.channel === "phone" && row.events === null)
    )
      return false;
    await update({
      ...said,
      ...ending,
      collected: end.collected,
      events,
      latency: end.latency,
    });
    return true;
  });
  if (ended) await purgeExpiredCalls(session.org); // the workspace's retention, as calls come in
  return ended;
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

import { createHash } from "node:crypto";

import { canRecord, type Tool, toolRole } from "@voice/agent-config";
import { and, desc, eq, isNull, lt, sql } from "drizzle-orm";
import type { AgentSpec } from "@voice/agent-config";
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
import { executeTool, inputProblem } from "@/server/integrations/integrations";
import {
  phoneSessionSeconds,
  scopeOf,
  type Session,
} from "@/server/runtime/session";
import {
  chargeCallMinutes,
  closeStaleCall,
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

/** The call so far, saved while it runs (PUT /api/runtime/call): never its status, outcome or billing. */
export const CallProgress = CallEnd.pick({
  language: true,
  collected: true,
  events: true,
});

/**
 * Saves the call so far: its transcript, collected data and language, replacing the last save (so a repeat is
 * harmless). Only while the call is in progress and has no transfer (a transfer's sessions merge their own
 * events at their end), and never once an end report has been saved. The end report replaces it. False if refused.
 */
export async function saveProgress(
  session: Session,
  progress: z.infer<typeof CallProgress>,
) {
  if (session.resume) return false;
  return withOrg(session.org, async (tx) => {
    const saved = await tx
      .update(calls)
      .set({
        language: progress.language,
        collected: progress.collected,
        events: progress.events as CallEvent[],
      })
      .where(
        and(
          eq(calls.id, session.sid),
          eq(calls.status, "in_progress"),
          isNull(calls.transfer),
          isNull(calls.latency), // only the end report sets it
        ),
      )
      .returning({ id: calls.id });
    return saved.length > 0;
  });
}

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
    // Events saved while the call ran (saveProgress) aren't an end report's: only latency says one came.
    const reported = row.latency !== null;
    const prior = {
      events: reported ? (row.events ?? []) : [],
      collected: reported ? row.collected : null,
    };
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
        collected: { ...prior.collected, ...end.collected },
        events: [...prior.events, ...events],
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
          ? { ...end.collected, ...prior.collected }
          : end.collected,
        events: [
          ...withTransferOutcome(events, transfer),
          ...(later ? prior.events : []),
        ],
        latency: [...end.latency, ...(later ? (row.latency ?? []) : [])],
        transfer: { ...transfer, first_reported: true },
      });
      return true;
    }
    if (row.status !== "in_progress" && !(row.channel === "phone" && !reported))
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

/** A stable attempt key (UUID shape) for one record action of one call: a retry reuses the first write. */
function recordAttemptKey(callId: string, toolId: string) {
  const h = createHash("sha256").update(`${callId}:${toolId}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/**
 * The record tools the design runs after the call, each once: only on an open-mode agent (a guided flow already
 * writes them in the call), never one a workflow step uses, and only actions that may run without the caller's yes.
 */
const recordTools = (spec: AgentSpec) =>
  spec.conversation?.mode !== "open"
    ? []
    : [
        ...new Map(
          spec.post_call_actions
            .filter((a) => a.type === "tool" && a.tool)
            .flatMap((a) => {
              const tool = spec.tools.find((t) => t.id === a.tool);
              return tool &&
                toolRole(tool) === "record" &&
                canRecord(tool) &&
                !spec.workflow.nodes.some((n) => n.tool === tool.id)
                ? [[tool.id, tool] as const]
                : [];
            }),
        ).values(),
      ].sort(
        // Creates first: an update may use the lead a create just made.
        (x, y) =>
          Number(y.action_id === "create_lead") -
          Number(x.action_id === "create_lead"),
      );

/** A call whose transfer is still going, or whose agent session is still to report, isn't over yet. */
const callIsFinal = (transfer: TransferRecord | null) => {
  const t = transfer && settled(transfer);
  return (
    !t ||
    (Boolean(t.first_reported) &&
      t.state !== "dialing" &&
      (!t.resumed || Boolean(t.merged)))
  );
};

const notRun = (tool: Tool, why: string): CallEvent => ({
  type: "tool",
  tool: tool.id,
  name: tool.name,
  input: {},
  ok: false,
  error: `Not run: ${why}`,
  ms: 0,
  after_call: true,
});

/** Parses the AI's input for a record action at the trust boundary: an object of the schema's fields, or why not. */
function recordInput(tool: Tool, json: string | undefined) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json ?? "");
  } catch {
    return { problem: "the call gave no usable details for it" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    return { problem: "the call gave no usable details for it" };
  const known = Object.keys(tool.input_schema.properties ?? {});
  const input = Object.fromEntries(
    Object.entries(parsed).filter(
      ([k, v]) =>
        known.includes(k) && v !== null && v !== "" && v !== undefined,
    ),
  );
  const problem = inputProblem(tool.input_schema, input);
  return problem
    ? { problem: `${problem} (the caller didn't give it)` }
    : { input };
}

/** Lead ids a successful create_lead result in these events names (an update may only touch those). */
const createdLeadIds = (spec: AgentSpec, events: CallEvent[]) =>
  new Set(
    events.flatMap((e) => {
      if (e.type !== "tool" || !e.ok) return [];
      const made = spec.tools.find((t) => t.id === e.tool);
      const id =
        made?.action_id === "create_lead" &&
        /"leadId":\s*"([^"]{1,200})"/.exec(e.result ?? "");
      return id ? [id[1]!] : [];
    }),
  );

/**
 * Takes the call's record actions under the row lock: those not yet claimed get a placeholder event, and are
 * returned; a second job finds them claimed and runs nothing. `outcomes` (by tool id) then replace the placeholders.
 */
async function claimRecords(session: Session, tools: Tool[]) {
  return withOrg(session.org, async (tx) => {
    const [row] = await tx
      .select({ events: calls.events })
      .from(calls)
      .where(eq(calls.id, session.sid))
      .for("update");
    const events = row?.events ?? [];
    const mine = tools.filter(
      (t) =>
        !events.some(
          (e) => e.type === "tool" && e.after_call && e.tool === t.id,
        ),
    );
    if (mine.length)
      await tx
        .update(calls)
        .set({
          events: [
            ...events,
            ...mine.map((t) => notRun(t, "started, no result recorded")),
          ],
        })
        .where(eq(calls.id, session.sid));
    return mine;
  });
}

async function finishRecords(
  session: Session,
  outcomes: Map<string, CallEvent>,
) {
  await withOrg(session.org, async (tx) => {
    const [row] = await tx
      .select({ events: calls.events })
      .from(calls)
      .where(eq(calls.id, session.sid))
      .for("update");
    await tx
      .update(calls)
      .set({
        events: (row?.events ?? []).map((e) =>
          e.type === "tool" && e.after_call ? (outcomes.get(e.tool) ?? e) : e,
        ),
      })
      .where(eq(calls.id, session.sid));
  });
}

/** Runs each claimed record action once through the trusted execute path; outcomes become call events, never thrown. */
async function runRecordActions(
  session: Session,
  spec: AgentSpec,
  tools: Tool[],
  inputs: { tool: string; input_json: string }[] | string,
  callEvents: CallEvent[],
) {
  const outcomes = new Map<string, CallEvent>();
  const leads = createdLeadIds(spec, callEvents);
  for (const tool of tools) {
    if (!tool.integration_id) {
      outcomes.set(tool.id, notRun(tool, "not connected"));
      continue;
    }
    if (typeof inputs === "string") {
      outcomes.set(tool.id, notRun(tool, inputs));
      continue;
    }
    const given = recordInput(
      tool,
      inputs.find((i) => i.tool === tool.id)?.input_json,
    );
    if (!given.input) {
      outcomes.set(tool.id, notRun(tool, given.problem!));
      continue;
    }
    const leadId = given.input.leadId;
    if (
      tool.action_id === "update_lead" &&
      Object.hasOwn(tool.input_schema.properties ?? {}, "leadId") &&
      !(typeof leadId === "string" && leads.has(leadId))
    ) {
      outcomes.set(
        tool.id,
        notRun(tool, "its lead wasn't created on this call"),
      );
      continue;
    }
    const started = Date.now();
    const base = {
      type: "tool" as const,
      tool: tool.id,
      name: tool.name,
      after_call: true as const,
      input: given.input,
    };
    try {
      const result = await executeTool(
        scopeOf(session),
        tool,
        given.input,
        session,
        recordAttemptKey(session.sid, tool.id),
      );
      const text =
        typeof result.body === "string"
          ? result.body
          : JSON.stringify(result.body ?? "");
      const done = {
        ...base,
        ok: result.ok,
        ...(result.ok
          ? { result: text?.slice(0, 500) }
          : { error: result.error }),
        execution: result.executionId,
        ms: Date.now() - started,
      };
      outcomes.set(tool.id, done);
      for (const id of createdLeadIds(spec, [done])) leads.add(id);
    } catch {
      outcomes.set(tool.id, {
        ...base,
        ok: false,
        error: "It could not be run.",
        ms: Date.now() - started,
      });
    }
  }
  await finishRecords(session, outcomes);
}

/**
 * The call's summary, when its agent's design has a summary step after the call and the caller said something;
 * in the same model call, the input of each record action (save the lead...), which then runs once the call is
 * over. A model call (the dashboard's AI provider); a failure leaves the call without a summary.
 */
export async function summarize(
  session: Session,
  options: { recordsOnly?: boolean } = {}, // after a transfer: the summary is already written
) {
  const [row] = await withOrg(session.org, (tx) =>
    tx
      .select({
        events: calls.events,
        spec: agentVersions.spec,
        transfer: calls.transfer,
      })
      .from(calls)
      .innerJoin(agentVersions, eq(agentVersions.id, calls.versionId))
      .where(eq(calls.id, session.sid)),
  );
  const note = options.recordsOnly
    ? undefined
    : row?.spec?.post_call_actions.find((a) => a.type === "summary")
        ?.description;
  const heard = row?.events?.some((e) => e.type === "heard");
  const all = row?.spec ? recordTools(row.spec) : [];
  const waiting = callIsFinal(row?.transfer as TransferRecord | null)
    ? all.filter(
        (t) =>
          !row?.events?.some(
            (e) => e.type === "tool" && e.after_call && e.tool === t.id,
          ),
      )
    : [];
  if (!row?.spec || !row.events || !heard || (!note && waiting.length === 0))
    return;
  const spec = row.spec;
  const events = row.events;
  // A browser test call never writes to the business's sheet or CRM; the owner sees what would have run.
  const rehearsal = waiting.length > 0 && session.rehearse === true;
  const records = rehearsal ? [] : waiting;
  const later = (inputs: Parameters<typeof runRecordActions>[3]) =>
    claimRecords(session, waiting).then((mine) =>
      runRecordActions(session, spec, mine, inputs, events).catch(() =>
        console.warn(`call ${session.sid}: record actions failed`),
      ),
    );
  if (rehearsal) {
    await later("test call");
    if (!note) return; // no model call for a test call that has nothing to summarise
  }
  if (!builderConfigured()) {
    if (records.length) await later("summary unavailable");
    return;
  }
  try {
    const answer = await summarizeCall(
      spec,
      note ?? "No note was asked for.",
      events,
      records,
    );
    if (note)
      await withOrg(session.org, (tx) =>
        tx
          .update(calls)
          .set({ summary: answer.summary })
          .where(eq(calls.id, session.sid)),
      );
    if (records.length) await later(answer.record_inputs);
  } catch (error) {
    if (!(error instanceof BuilderError)) throw error;
    console.warn(`call ${session.sid}: no summary: ${error.message}`);
    if (records.length) await later("summary unavailable");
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
  failureReason: calls.failureReason,
};

export const CALL_LIST_LIMIT = 100;

/** The workspace's newest calls that match `filters` (checked with CallFilters), each with how many match in all. */
// shortcut: the newest 100; page through them once workspaces have more.
export async function listCalls(scope: OrgScope, filters: CallFilters = {}) {
  await closeLostCalls(scope.organizationId);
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
  await closeLostCalls(scope.organizationId, id);
  const [row] = await withOrg(scope.organizationId, (tx) =>
    tx
      .select({
        ...summaryColumns,
        collected: calls.collected,
        events: calls.events,
        latency: calls.latency,
        summary: calls.summary,
      })
      .from(calls)
      .innerJoin(agents, eq(agents.id, calls.agentId))
      .innerJoin(agentVersions, eq(agentVersions.id, calls.versionId))
      .leftJoin(users, eq(users.id, calls.userId))
      .where(eq(calls.id, id)),
  );
  return row;
}

export const LOST_MARGIN_MS = 5 * 60 * 1000; // past a call's longest possible length, before it's called lost
export const NEVER_CONNECTED_MS = 5 * 60 * 1000; // a call with nothing heard by then never connected
const DEFAULT_LIMIT_SECONDS = 60 * 60; // a call whose version sets no limit
export const CONNECTION_LOST = "Connection lost";
export const DIDNT_CONNECT = "Didn't connect";

/**
 * Closes the workspace's calls still "in progress" that can't be live any more, when calls are listed or read: past
 * their version's call limit (else an hour) plus a margin, "Connection lost", keeping the transcript saved so far;
 * or, with no events and started more than NEVER_CONNECTED_MS ago, "Didn't connect". Both end with no outcome.
 * A phone call that connected goes through closeStaleCall, so its minutes are charged once and only for the time
 * known; one that never connected is left to closeUnconnectedCalls. Nothing is charged for a call that never
 * connected. `id`: just that call.
 */
// shortcut: scans the workspace's in-progress calls (at most 50) on each read; index them once workspaces have many.
export async function closeLostCalls(organizationId: string, id?: string) {
  const now = Date.now();
  const open = await withOrg(organizationId, (tx) =>
    tx
      .select({
        id: calls.id,
        channel: calls.channel,
        startedAt: calls.startedAt,
        connectedAt: calls.connectedAt,
        heard: sql<boolean>`coalesce(jsonb_array_length(${calls.events}), 0) > 0`,
        spec: agentVersions.spec,
      })
      .from(calls)
      .innerJoin(agentVersions, eq(agentVersions.id, calls.versionId))
      .where(
        and(
          eq(calls.status, "in_progress"),
          lt(calls.startedAt, new Date(now - NEVER_CONNECTED_MS)),
          id ? eq(calls.id, id) : undefined,
        ),
      )
      .limit(50),
  );
  for (const call of open) {
    const limit =
      (call.spec?.call_limit?.max_seconds ?? DEFAULT_LIMIT_SECONDS) * 1000;
    const lostAfter = limit + LOST_MARGIN_MS;
    if (call.channel === "phone") {
      if (call.connectedAt)
        await closeStaleCall(organizationId, call.id, new Date(now), {
          afterMs: lostAfter,
          reason: CONNECTION_LOST,
        });
      continue;
    }
    const lost = now - call.startedAt.getTime() > lostAfter;
    if (call.heard && !lost) continue;
    await withOrg(organizationId, (tx) =>
      tx
        .update(calls)
        .set({
          status: "ended",
          outcome: null,
          endedAt: new Date(
            call.heard
              ? Math.min(now, call.startedAt.getTime() + limit)
              : call.startedAt.getTime(),
          ),
          failureReason: call.heard ? CONNECTION_LOST : DIDNT_CONNECT,
        })
        .where(
          and(
            eq(calls.id, call.id),
            eq(calls.status, "in_progress"), // a report that landed meanwhile wins
            call.heard
              ? undefined
              : sql`coalesce(jsonb_array_length(${calls.events}), 0) = 0`,
          ),
        ),
    );
  }
}

/** How the call went, in words. */
export function callResult(call: {
  status: CallStatus;
  outcome: CallOutcome | null;
  startedAt: Date;
  failureReason?: string | null;
}) {
  if (call.failureReason === CONNECTION_LOST)
    return "Connection lost: saved up to where it dropped";
  if (call.failureReason === DIDNT_CONNECT) return DIDNT_CONNECT;
  if (call.status === "failed") return "Failed";
  if (call.status === "in_progress") return "In progress";
  if (call.outcome === "handoff") return "Handed to a person";
  if (call.outcome === "time_limit") return "Reached its time limit";
  return call.outcome === "ended" ? "Ended by the agent" : "Caller left";
}

/** "Test call, typed" for a call from the dashboard's test console. */
export const callKind = (call: { channel: string; mode: string }) =>
  call.channel === "phone"
    ? "Phone call"
    : `Test call, ${call.mode === "text" ? "typed" : "by voice"}`;

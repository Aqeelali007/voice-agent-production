import { randomUUID } from "node:crypto";

import { and, eq, isNull, ne } from "drizzle-orm";
import { z } from "zod";

import {
  agents,
  agentVersions,
  calls,
  phoneNumbers,
  telephonyAccounts,
} from "@/db/schema";
import { publicBaseUrl, runtimePublicWsUrl } from "@/env";
import { audit } from "@/server/agents/agents";
import { STATUS_INFO } from "@/server/agents/lifecycle";
import { credentialsConfigured } from "@/server/integrations/secrets";
import { overLimit } from "@/server/rate-limit";
import { phoneSessionToken, runtimeConfigured } from "@/server/runtime/session";
import { callerKey } from "@/server/telephony/caller-key";
import {
  callAllowance,
  chargeCallMinutes,
  closeUnconnectedCalls,
} from "@/server/telephony/call-minutes";
import {
  numberLive,
  routeNumber,
  telephonyProblem,
} from "@/server/telephony/telephony";
import { addLead } from "@/server/telephony/voicelink";
import { voicelinkProblem } from "@/server/telephony/voicelink-numbers";
import {
  callTicket,
  readCallTicket,
  readWorkspaceTicket,
  workspaceTicket,
} from "@/server/telephony/voicelink-tickets";
import { maskCaller, toE164 } from "@/server/telephony/vobiz";
import { type OrgScope, withOrg } from "@/server/tenancy";

// VoiceLink phone calls. VoiceLink limits the addresses it is given to 255 characters, so every address carries a
// short signed ticket (voicelink-tickets.ts), never a session token:
//  - each workspace has one bot at VoiceLink (voicelink.ts, ensureRouting) streaming to .../voicelink/ws?w=<workspace
//    ticket>; the runtime trades that for a session at the connect route below, with the dialled number, which is how
//    an incoming call finds its workspace, number and agent;
//  - an outbound call (add_lead) streams to .../voicelink/ws?t=<call ticket>;
//  - the end of every call is posted to the status route with the workspace ticket.
// Every refusal is an empty 4xx response. Logs never hold full numbers, tickets or tokens.

export const STATUS_PATH = "/api/telephony/voicelink/status";
export const CONNECT_PATH = "/api/runtime/telephony/voicelink/connect";
const MAX_URL = 255; // VoiceLink's limit on a websocket_url and a webhook_url

/** The workspace's bot addresses: where its calls stream to, and where VoiceLink posts the end of each. */
export function workspaceUrls(org: string) {
  const ticket = workspaceTicket(org);
  const ws = runtimePublicWsUrl();
  const base = publicBaseUrl();
  return ticket && ws && base
    ? {
        ws: `${ws}/voicelink/ws?w=${ticket}`,
        webhook: `${base}${STATUS_PATH}?w=${ticket}`,
      }
    : undefined;
}

const REFUSED = (status = 404) => new Response(null, { status });

/** The request's JSON body, or undefined when it's too big or not JSON. */
async function readJson(request: Request, max: number): Promise<unknown> {
  const text = await request.text().catch(() => "");
  if (!text || text.length > max) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** VoiceLink numbers come without "+" or with or without the country code: 10 digits is +91. */
export function normalizeNumber(raw: string | undefined) {
  const digits = (raw ?? "").replace(/\D/g, "");
  if (digits.length === 10) return toE164(`91${digits}`);
  if (digits.length === 11 && digits.startsWith("0"))
    return toE164(`91${digits.slice(1)}`);
  return toE164(digits);
}

/** The longest the call may run: the credits' allowance, or the agent's own limit if that is shorter. */
const capSeconds = (allowed: number, limit?: number) =>
  limit ? Math.min(allowed, limit) : allowed;

// VoiceLink ids look like 1764828073.53871; SIP call ids may also hold @ and :
const CALL_ID = /^[A-Za-z0-9._:@-]{4,128}$/;

const lineReady = () =>
  Boolean(
    runtimePublicWsUrl() &&
    publicBaseUrl() &&
    runtimeConfigured() &&
    credentialsConfigured(),
  );

const Connect = z
  .strictObject({
    ticket: z.string().max(200).optional(),
    workspace: z.string().max(200).optional(),
    to: z.string().max(40).optional(),
    from: z.string().max(40).optional(),
    callSid: z.string().regex(CALL_ID).optional(),
  })
  .refine((b) => (b.ticket === undefined) !== (b.workspace === undefined));

/**
 * The runtime asks for a call's session (POST /api/runtime/telephony/voicelink/connect, body {ticket | workspace,
 * to?, from?, callSid?}; answers {token}, or an empty 4xx):
 *  - `ticket` (an outbound call's): the call must be ours, live and not yet answered by another sid; `callSid` is kept
 *    as its provider id;
 *  - `workspace` (an incoming call through the workspace's bot): `to` must be one of that workspace's own live
 *    VoiceLink numbers with an agent and credits; the call's row is made, once per `callSid`, and a repeat of it
 *    before the runtime connects gets a fresh token.
 */
export async function connectVoicelink(request: Request) {
  const parsed = Connect.safeParse(await readJson(request, 2048));
  if (!parsed.success) return REFUSED(400);
  const body = parsed.data;
  if (!lineReady()) {
    console.warn("voicelink connect: the phone line isn't set up");
    return REFUSED();
  }
  const placed = body.ticket ? readCallTicket(body.ticket) : undefined;
  const org = placed?.org ?? readWorkspaceTicket(body.workspace);
  if (!org) return REFUSED(401);
  if (await overLimit("telephony.webhook", org)) return REFUSED(429);
  const started = placed
    ? await outboundSession(org, placed.call, body.callSid)
    : await inboundSession(org, body);
  if (typeof started === "string") {
    console.warn(`voicelink connect: refused, ${started}`);
    return REFUSED();
  }
  const token = phoneSessionToken({
    id: started.id,
    org,
    user: started.user,
    agent: started.agent,
    version: started.version,
    maxSeconds: started.maxSeconds,
    carrier: "voicelink",
    callSeconds: capSeconds(started.allowed, started.maxSeconds),
  });
  console.info(`voicelink connect: call ${started.id} streaming`);
  return Response.json({ token });
}

/** An outbound call's session: it was made when the call was placed (placeVoicelinkCall). */
async function outboundSession(org: string, id: string, callSid?: string) {
  return withOrg(org, async (tx) => {
    const [call] = await tx
      .select({
        agentId: calls.agentId,
        versionId: calls.versionId,
        userId: calls.userId,
        providerCallId: calls.providerCallId,
        status: agents.status,
        spec: agentVersions.spec,
      })
      .from(calls)
      .innerJoin(agents, eq(agents.id, calls.agentId))
      .innerJoin(agentVersions, eq(agentVersions.id, calls.versionId))
      .where(
        and(
          eq(calls.id, id),
          eq(calls.channel, "phone"),
          eq(calls.direction, "outbound"),
          eq(calls.carrier, "voicelink"),
          eq(calls.status, "in_progress"),
          isNull(calls.connectedAt),
        ),
      )
      .for("update", { of: calls });
    if (!call?.userId) return "not a placed call waiting for its answer";
    if (STATUS_INFO[call.status].group !== "online")
      return "the agent isn't online";
    if (callSid) {
      if (call.providerCallId && call.providerCallId !== callSid)
        return "another call sid";
      const [taken] = await tx
        .select({ id: calls.id })
        .from(calls)
        .where(
          and(
            eq(calls.channel, "phone"),
            eq(calls.providerCallId, callSid),
            ne(calls.id, id),
          ),
        );
      if (taken) return "a call sid another call has";
      await tx
        .update(calls)
        .set({ providerCallId: callSid })
        .where(eq(calls.id, id));
    }
    const allowance = await callAllowance(tx, org, callSid);
    if ("error" in allowance) return "no credits";
    return {
      id,
      user: call.userId,
      agent: call.agentId,
      version: call.versionId,
      maxSeconds: call.spec?.call_limit?.max_seconds,
      allowed: allowance.seconds,
    };
  });
}

/**
 * An incoming call's session, after creating the call's record: the dialled number must be a live, verified VoiceLink
 * number of this workspace with an agent that's online, and the workspace's credits must cover a call.
 */
async function inboundSession(
  org: string,
  body: { to?: string; from?: string; callSid?: string },
) {
  const callId = body.callSid;
  const did = normalizeNumber(body.to);
  if (!callId || !did) return "no call sid or number";
  const caller = normalizeNumber(body.from);
  const route = await routeNumber(did);
  if (!route?.agent_id || route.organization_id !== org)
    return "not this workspace's number, or it has no agent";
  const agentId = route.agent_id;
  return withOrg(org, async (tx) => {
    await closeUnconnectedCalls(tx, org);
    const [line] = await tx
      .select({
        provider: phoneNumbers.provider,
        managed: phoneNumbers.managed,
        status: phoneNumbers.status,
        paidThrough: phoneNumbers.paidThrough,
        kyc: telephonyAccounts.kycStatus,
        connectedBy: telephonyAccounts.connectedBy,
      })
      .from(phoneNumbers)
      .innerJoin(
        telephonyAccounts,
        eq(telephonyAccounts.id, phoneNumbers.accountId),
      )
      .where(eq(phoneNumbers.id, route.phone_number_id));
    if (
      !line ||
      line.provider !== "voicelink" ||
      line.status !== "active" ||
      line.kyc !== "completed" ||
      !numberLive(line)
    )
      return "not a live VoiceLink number";
    const allowance = await callAllowance(tx, org, callId);
    if ("error" in allowance) return "no credits";
    const [agent] = await tx
      .select({
        status: agents.status,
        createdBy: agents.createdBy,
        versionId: agents.deployedVersionId,
        spec: agentVersions.spec,
      })
      .from(agents)
      .innerJoin(agentVersions, eq(agentVersions.id, agents.deployedVersionId))
      .where(eq(agents.id, agentId));
    if (!agent?.versionId || STATUS_INFO[agent.status].group !== "online")
      return "the agent isn't online";
    const user = line.connectedBy ?? agent.createdBy;
    if (!user) return "nobody to run the call as";
    const answer = {
      user,
      version: agent.versionId,
      maxSeconds: agent.spec?.call_limit?.max_seconds,
      allowed: allowance.seconds,
    };
    const [row] = await tx
      .insert(calls)
      .values({
        id: randomUUID(),
        organizationId: org,
        agentId: agentId,
        versionId: agent.versionId,
        channel: "phone",
        direction: "inbound",
        mode: "voice",
        caller: maskCaller(caller),
        callerKey: callerKey(org, caller),
        providerCallId: callId,
        carrier: "voicelink",
      })
      .onConflictDoNothing()
      .returning({ id: calls.id });
    if (row) return { ...answer, id: row.id, agent: agentId };
    // A repeat of this callId is answered again (a fresh token) only while no runtime session has connected.
    const [retry] = await tx
      .select({
        id: calls.id,
        versionId: calls.versionId,
        spec: agentVersions.spec,
      })
      .from(calls)
      .innerJoin(agentVersions, eq(agentVersions.id, calls.versionId))
      .where(
        and(
          eq(calls.channel, "phone"),
          eq(calls.providerCallId, callId),
          eq(calls.agentId, agentId),
          eq(calls.status, "in_progress"),
          isNull(calls.connectedAt),
        ),
      );
    return retry
      ? {
          ...answer,
          id: retry.id,
          agent: agentId,
          version: retry.versionId,
          maxSeconds: retry.spec?.call_limit?.max_seconds,
        }
      : "a repeated call";
  });
}

const Text = z.string().max(100).optional().catch(undefined);
const Payload = z.looseObject({
  event: Text,
  callId: Text,
  call_id: Text,
  callSid: Text,
  call_sid: Text,
  id: Text,
  callStatus: Text,
  call_status: Text,
  status: Text,
  durationSeconds: z.unknown().optional(),
  duration: z.unknown().optional(),
  callEndTime: z.unknown().optional(),
  endedAt: z.unknown().optional(),
});
const ENDED = ["call.ended", "call.completed"];
const NOT_ANSWERED = ["no-answer", "failed", "busy", "canceled", "cancelled"];
const TERMINAL = ["completed", "ended", "no_answer", ...NOT_ANSWERED];
const present = (v: unknown) => v !== undefined && v !== null && v !== "";

/**
 * VoiceLink's end-of-call webhook (dynamic post-call, or lifecycle events, possibly nested under `call`). Only an
 * end (`call.ended`, `call.completed`, or a post-call with no event) finishes the call, once, and bills its minutes
 * from our own clock. The workspace ticket in the address names the workspace; the call is found by the provider call id in the payload.
 */
export async function endVoicelinkCall(request: Request) {
  const org = readWorkspaceTicket(new URL(request.url).searchParams.get("w"));
  if (!org) return REFUSED(401);
  const body = await readJson(request, 64 * 1024);
  const top = Payload.safeParse(body);
  if (!top.success) return new Response(null, { status: 400 });
  const nested = Payload.safeParse((body as { call?: unknown }).call ?? {});
  const p = { ...top.data, ...(nested.success ? nested.data : {}) };
  const event = top.data.event ?? nested.data?.event;
  const providerId = p.callId ?? p.call_id ?? p.callSid ?? p.call_sid ?? p.id;
  const status = (
    p.callStatus ??
    p.call_status ??
    p.status ??
    ""
  ).toLowerCase();
  // Without an event this is the dynamic post-call: it ends the call only if it says the call is over.
  const ended =
    event === undefined
      ? TERMINAL.includes(status) ||
        [p.durationSeconds, p.duration, p.callEndTime, p.endedAt].some(present)
      : ENDED.includes(event);
  if (!ended || !providerId) return Response.json({ status: "received" });

  await withOrg(org, async (tx) => {
    const [call] = await tx
      .select({
        id: calls.id,
        channel: calls.channel,
        connectedAt: calls.connectedAt,
      })
      .from(calls)
      .where(
        and(
          eq(calls.providerCallId, providerId),
          eq(calls.channel, "phone"),
          eq(calls.carrier, "voicelink"),
          eq(calls.status, "in_progress"),
        ),
      )
      .for("update");
    if (!call) return; // unknown, another call's id, or already ended: nothing to do
    const endedAt = new Date();
    const unanswered = !call.connectedAt && NOT_ANSWERED.includes(status);
    await tx
      .update(calls)
      .set({
        status: unanswered ? "failed" : "ended",
        endedAt,
        providerCallId: providerId,
        ...(unanswered && { failureReason: "No one answered the call." }),
      })
      .where(eq(calls.id, call.id));
    await chargeCallMinutes(tx, org, call, endedAt);
  });
  return Response.json({ status: "received" });
}

// ---- Outbound ----------------------------------------------------------------------------------------------

const tenDigits = (e164: string) => /^\+91(\d{10})$/.exec(e164)?.[1];

/** Whether the voice service answers at its public address (any reply below 500 will do). */
async function runtimeAnswers() {
  const url = runtimePublicWsUrl()?.replace(/^ws/, "http");
  if (!url) return false;
  const reply = await fetch(url, { signal: AbortSignal.timeout(5000) }).catch(
    () => undefined,
  );
  return reply !== undefined && reply.status < 500;
}

/**
 * Places a call from the agent's VoiceLink number: the call's record and token first, then VoiceLink's `add_lead`
 * (which dials the person and streams to the runtime). A failure marks the call failed. Rules (managers only,
 * consent, parse) are checked by placeCall.
 */
export async function placeVoicelinkCall(
  scope: OrgScope,
  agentId: string,
  to: string,
): Promise<{ error?: string; callId?: string }> {
  const customer = tenDigits(to);
  if (!customer)
    return { error: "VoiceLink calls only reach Indian numbers (+91)." };
  const problem = telephonyProblem() ?? voicelinkProblem();
  if (problem) return { error: problem };
  const limited = await overLimit("telephony.call", scope.userId);
  if (limited) return { error: limited };

  // A dead tunnel would ring the person and cut them off on answer: say so instead of dialling.
  if (!(await runtimeAnswers()))
    return {
      error:
        "The voice service's public address (RUNTIME_PUBLIC_URL) isn't answering, so the call would cut as soon as it's answered. Start the tunnel or fix the address, restart the dashboard, then try again.",
    };

  const org = scope.organizationId;
  const id = randomUUID();
  const placed = await withOrg(org, async (tx) => {
    await closeUnconnectedCalls(tx, org);
    const [agent] = await tx
      .select({
        status: agents.status,
        versionId: agents.deployedVersionId,
        spec: agentVersions.spec,
        from: phoneNumbers.number,
        managed: phoneNumbers.managed,
        numberStatus: phoneNumbers.status,
        paidThrough: phoneNumbers.paidThrough,
        kyc: telephonyAccounts.kycStatus,
        clientId: telephonyAccounts.authId,
      })
      .from(agents)
      .leftJoin(agentVersions, eq(agentVersions.id, agents.deployedVersionId))
      .leftJoin(phoneNumbers, eq(phoneNumbers.agentId, agents.id))
      .leftJoin(
        telephonyAccounts,
        eq(telephonyAccounts.id, phoneNumbers.accountId),
      )
      .where(eq(agents.id, agentId));
    if (!agent?.from) return "Give this agent a phone number first.";
    if (
      agent.numberStatus !== "active" ||
      agent.kyc !== "completed" ||
      !numberLive({
        managed: agent.managed ?? false,
        status: agent.numberStatus,
        paidThrough: agent.paidThrough,
      })
    )
      return "The agent's number isn't active: its rent is unpaid or it's being released.";
    if (!agent.versionId || STATUS_INFO[agent.status].group !== "online")
      return "Put the agent online first: its calls are answered by the version in use.";
    if (agent.from === to) return "That's the agent's own number.";
    const allowance = await callAllowance(tx, org);
    if ("error" in allowance) return allowance.error;
    await tx.insert(calls).values({
      id,
      organizationId: org,
      agentId,
      versionId: agent.versionId,
      channel: "phone",
      direction: "outbound",
      mode: "voice",
      caller: maskCaller(to),
      callerKey: callerKey(org, to),
      userId: scope.userId,
      carrier: "voicelink",
    });
    return {
      from: agent.from,
      clientId: agent.clientId!,
      allowed: allowance.seconds,
      version: agent.versionId,
      maxSeconds: agent.spec?.call_limit?.max_seconds,
    };
  });
  if (typeof placed === "string") return { error: placed };

  // A call ticket and the workspace's own status address; VoiceLink takes 255 characters at most for each.
  const ticket = callTicket(org, id);
  const urls = workspaceUrls(org);
  const wsUrl = `${runtimePublicWsUrl()}/voicelink/ws?t=${ticket}`;
  const tooLong =
    !ticket || !urls || wsUrl.length > MAX_URL || urls.webhook.length > MAX_URL;
  if (tooLong)
    console.warn(
      `voicelink: call ${id} addresses too long (${wsUrl.length}, ${urls?.webhook.length ?? 0})`,
    );
  const lead =
    tooLong || !urls
      ? ("rejected" as const)
      : await addLead({
          clientId: placed.clientId,
          didNumber: tenDigits(placed.from) ?? placed.from.replace(/\D/g, ""),
          customerNumber: customer,
          wsUrl,
          webhookUrl: urls.webhook,
          customParameters: { call: id },
        });
  if (lead !== "rejected") {
    await withOrg(org, (tx) =>
      audit(
        tx,
        scope,
        "telephony.call_placed",
        id,
        { agentId, to: maskCaller(to) },
        "call",
      ),
    );
    if (lead === "ok") {
      console.info(`voicelink: call ${id} placed`);
      return { callId: id };
    }
    // No clear answer: it may still ring, so the call stays as it is (the stale closer cleans it up later).
    console.warn(`voicelink: call ${id} unconfirmed`);
    return {
      error:
        "VoiceLink didn't confirm the call, and it may still ring. Check Calls before trying again.",
    };
  }
  const error =
    "VoiceLink couldn't place the call. Check the number, and that the agent's number has outbound calling set up.";
  await withOrg(org, (tx) =>
    tx
      .update(calls)
      .set({ status: "failed", endedAt: new Date(), failureReason: error })
      .where(and(eq(calls.id, id), eq(calls.status, "in_progress"))),
  );
  console.warn(`voicelink: call ${id} not placed`);
  return { error };
}

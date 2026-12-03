import { randomUUID } from "node:crypto";

import { and, eq, isNull, ne, or } from "drizzle-orm";

import { agents, agentVersions, calls, phoneNumbers } from "@/db/schema";
import { publicBaseUrl, runtimePublicWsUrl } from "@/env";
import { STATUS_INFO } from "@/server/agents/lifecycle";
import { credentialsConfigured } from "@/server/integrations/secrets";
import { phoneSessionToken, runtimeConfigured } from "@/server/runtime/session";
import {
  callAllowance,
  chargeCallMinutes,
  closeUnconnectedCalls,
  PENDING_MS,
} from "@/server/telephony/call-minutes";
import { callbackOf } from "@/server/telephony/outbound";
import {
  freshNonce,
  numberLive,
  routeNumber,
  vobizAccount,
} from "@/server/telephony/telephony";
import {
  ANSWER_PATH,
  type CallbackFields,
  HANGUP_PATH,
  HANGUP_XML,
  maskCaller,
  streamXml,
  toE164,
  verifySignature,
} from "@/server/telephony/vobiz";
import { callerKey } from "@/server/telephony/caller-key";
import { withOrg } from "@/server/tenancy";

// Vobiz's callbacks for a workspace's numbers (/api/telephony/vobiz/*). A verified callback's nonce is kept for a
// few minutes, and a repeat of it is refused like any unverified request: Vobiz signs the address and a random
// per-request nonce, not the body, so a captured request could otherwise be replayed with other fields.
// They come from the internet without a
// session, so each is routed by the number alone (or, for a call the agent placed, by our signed query: see
// outbound.ts), then must carry the workspace's own Vobiz signature before anything is written. A request that
// can't be verified gets 403 and an empty body, whatever the reason, so nobody learns which numbers we serve.
// Logs never hold numbers or secrets.

export const xml = (body: string) =>
  new Response(body, {
    headers: { "content-type": "application/xml; charset=utf-8" },
  });
export const FORBIDDEN = () => new Response(null, { status: 403 });
const CALL_UUID = /^[A-Za-z0-9-]{8,64}$/;

/** The workspace (and its account's token) a signed callback for one of these numbers comes from. */
async function verified(
  numbers: (string | undefined)[],
  path: string,
  headers: Headers,
) {
  const base = publicBaseUrl(); // never the request's Host or X-Forwarded-* headers: those are the caller's
  for (const raw of numbers) {
    const e164 = toE164(raw);
    const route = e164 && (await routeNumber(e164));
    if (!route) continue;
    const account = await vobizAccount(route.organization_id);
    if (
      base &&
      account &&
      verifySignature(headers, `${base}${path}`, account.token)
    )
      return (await freshNonce(route.organization_id, headers))
        ? { org: route.organization_id, route, account }
        : undefined;
  }
  return undefined;
}

/**
 * The workspace, call and account of a callback about one of the workspace's own calls: our signed query names
 * them (outbound.ts, callbackUrl), and Vobiz's signature must be the workspace's.
 */
export async function verifiedCall(
  query: URLSearchParams,
  purpose: "answer" | "transfer" | "transfer-result",
  path: string,
  headers: Headers,
) {
  const target = callbackOf(query, purpose);
  const base = publicBaseUrl();
  const account = target && (await vobizAccount(target.org));
  return base &&
    target &&
    account &&
    verifySignature(headers, `${base}${path}`, account.token) &&
    (await freshNonce(target.org, headers))
    ? { ...target, account }
    : undefined;
}

const hangUp = (why: string) => {
  console.warn(`vobiz answer: hung up, ${why}`);
  return xml(HANGUP_XML);
};

const phoneLineReady = () =>
  Boolean(
    runtimePublicWsUrl() &&
    publicBaseUrl() &&
    runtimeConfigured() &&
    credentialsConfigured(),
  );

/**
 * Answers a call: an incoming one streams to the voice runtime for the number's live agent, or hangs up; one the
 * agent placed is named by `query` (answerPlacedCall).
 */
export async function answerCall(
  fields: CallbackFields,
  headers: Headers,
  query = new URLSearchParams(),
) {
  const ws = runtimePublicWsUrl();
  if (!ws || !phoneLineReady()) {
    console.warn("vobiz answer: hung up, the phone line isn't set up");
    return xml(HANGUP_XML);
  }
  if (query.has("call") || query.has("sig"))
    return answerPlacedCall(fields, headers, query, ws);
  const found = await verified([fields.To], ANSWER_PATH, headers);
  if (!found) {
    console.warn("vobiz answer: refused an unverified request");
    return FORBIDDEN();
  }
  const { route, account } = found;
  if (!fields.CallUUID || !CALL_UUID.test(fields.CallUUID))
    return hangUp("no call id");
  if (fields.Direction && fields.Direction.toLowerCase() !== "inbound")
    return hangUp("not an incoming call");
  if (!route.agent_id) return hangUp("the number has no agent");

  const started = await withOrg(route.organization_id, async (tx) => {
    await closeUnconnectedCalls(tx, route.organization_id);
    // Rent is checked here too, so a renewal job that didn't run never gives a platform-supplied number free calls.
    const [line] = await tx
      .select({
        managed: phoneNumbers.managed,
        status: phoneNumbers.status,
        paidThrough: phoneNumbers.paidThrough,
        provider: phoneNumbers.provider,
      })
      .from(phoneNumbers)
      .where(eq(phoneNumbers.id, route.phone_number_id));
    if (line?.provider === "voicelink") return "not a Vobiz number"; // VoiceLink numbers answer on their own route
    if (!line || !numberLive(line)) return "the number's rent isn't paid";
    if (
      account.managed &&
      "error" in
        (await callAllowance(tx, route.organization_id, fields.CallUUID))
    )
      return "the workspace's credits can't cover a call"; // or no call price is set

    const [agent] = await tx
      .select({
        status: agents.status,
        createdBy: agents.createdBy,
        versionId: agents.deployedVersionId,
        spec: agentVersions.spec,
      })
      .from(agents)
      .innerJoin(agentVersions, eq(agentVersions.id, agents.deployedVersionId))
      .where(eq(agents.id, route.agent_id!));
    if (!agent?.versionId || STATUS_INFO[agent.status].group !== "online")
      return "the agent isn't online";
    const user = account.connectedBy ?? agent.createdBy;
    if (!user) return "nobody to run the call as";
    const answer = {
      user,
      version: agent.versionId,
      maxSeconds: agent.spec?.call_limit?.max_seconds,
    };
    const [row] = await tx
      .insert(calls)
      .values({
        id: randomUUID(),
        organizationId: route.organization_id,
        agentId: route.agent_id!,
        versionId: agent.versionId,
        channel: "phone",
        direction: "inbound",
        mode: "voice",
        caller: maskCaller(fields.From),
        callerKey: callerKey(route.organization_id, fields.From),
        providerCallId: fields.CallUUID,
      })
      .onConflictDoNothing()
      .returning({ id: calls.id, versionId: calls.versionId });
    if (row) return { ...answer, id: row.id };
    // Vobiz asked again for this CallUUID: answered again (a fresh token for the same call) only while no
    // runtime session has connected to it, so a retry after a lost answer still reaches the agent.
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
          eq(calls.providerCallId, fields.CallUUID!),
          eq(calls.agentId, route.agent_id!),
          eq(calls.status, "in_progress"),
          isNull(calls.connectedAt),
        ),
      );
    // The call keeps the version it started with, so its token lasts as long as that version's limit says.
    return retry
      ? {
          ...answer,
          id: retry.id,
          version: retry.versionId,
          maxSeconds: retry.spec?.call_limit?.max_seconds,
        }
      : "a repeated answer request";
  });
  if (typeof started === "string") return hangUp(started);
  const { id } = started;

  const token = phoneSessionToken({
    id,
    org: route.organization_id,
    user: started.user,
    agent: route.agent_id,
    version: started.version,
    maxSeconds: started.maxSeconds,
  });
  console.info(`vobiz answer: call ${id} streaming to the runtime`);
  return xml(streamXml(`${ws}/vobiz/ws?token=${token}`));
}

/**
 * Answers a call the agent placed (outbound.ts), once the person picks up: the call named by our signed query,
 * still waiting for its answer, streams to the runtime. Its From and To are the agent's number and the person's,
 * so nothing is routed by them. A retry before the runtime connects is answered again; later, it hangs up.
 */
async function answerPlacedCall(
  fields: CallbackFields,
  headers: Headers,
  query: URLSearchParams,
  ws: string,
) {
  const found = await verifiedCall(query, "answer", ANSWER_PATH, headers);
  if (!found) {
    console.warn("vobiz answer: refused an unverified request");
    return FORBIDDEN();
  }
  const { org, call: id, account } = found;
  const uuid = fields.CallUUID;
  if (!uuid || !CALL_UUID.test(uuid)) return hangUp("no call id");
  const started = await withOrg(org, async (tx) => {
    const [call] = await tx
      .select({
        agentId: calls.agentId,
        versionId: calls.versionId,
        userId: calls.userId,
        startedAt: calls.startedAt,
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
          eq(calls.status, "in_progress"),
          // waiting for its answer, or answered with this CallUUID and no session connected yet (a retry)
          or(
            isNull(calls.providerCallId),
            and(eq(calls.providerCallId, uuid), isNull(calls.connectedAt)),
          ),
        ),
      )
      .for("update", { of: calls }); // so it can't be failed (placeCall) or connect between this check and the update
    if (!call) return "not a placed call waiting for its answer";
    const fail = async (reason: string) => {
      await tx
        .update(calls)
        .set({ status: "failed", endedAt: new Date(), failureReason: reason })
        .where(eq(calls.id, id));
      return reason;
    };
    if (Date.now() - call.startedAt.getTime() > PENDING_MS)
      return fail("The call was answered too late to start the agent.");
    if (STATUS_INFO[call.status].group !== "online")
      return fail("The agent went offline before the call was answered.");
    const user = call.userId ?? account.connectedBy;
    if (!user) return fail("Nobody to run the call as.");
    const [taken] = await tx
      .select({ id: calls.id })
      .from(calls)
      .where(
        and(
          eq(calls.channel, "phone"),
          eq(calls.providerCallId, uuid),
          ne(calls.id, id),
        ),
      );
    if (taken) return "a CallUUID another call has";
    await tx
      .update(calls)
      .set({ providerCallId: uuid })
      .where(eq(calls.id, id));
    return {
      user,
      agent: call.agentId,
      version: call.versionId,
      maxSeconds: call.spec?.call_limit?.max_seconds,
    };
  });
  if (typeof started === "string") return hangUp(started);
  const token = phoneSessionToken({ id, org, ...started });
  console.info(`vobiz answer: placed call ${id} streaming to the runtime`);
  return xml(streamXml(`${ws}/vobiz/ws?token=${token}`));
}

/**
 * The call hung up: ends its record if the runtime never reported the end (its own report still lands later,
 * see endCall). A placed call (named by our signed query) that was never answered fails. Repeats change nothing.
 */
export async function hangupCall(
  fields: CallbackFields,
  headers: Headers,
  query = new URLSearchParams(),
) {
  if (!publicBaseUrl() || !credentialsConfigured()) return FORBIDDEN();
  const placed = query.has("call") || query.has("sig");
  const found = placed
    ? await verifiedCall(query, "answer", HANGUP_PATH, headers)
    : // Ours is To on an incoming call and From on an outgoing one.
      await verified([fields.To, fields.From], HANGUP_PATH, headers);
  if (!found) {
    console.warn("vobiz hangup: refused an unverified request");
    return FORBIDDEN();
  }
  if ("call" in found)
    await withOrg(found.org, (tx) =>
      tx
        .update(calls)
        .set({
          status: "failed",
          endedAt: new Date(),
          failureReason: "No one answered the call.",
        })
        .where(
          and(
            eq(calls.id, found.call),
            eq(calls.status, "in_progress"),
            isNull(calls.providerCallId),
          ),
        ),
    );
  if (fields.CallUUID)
    await withOrg(found.org, async (tx) => {
      // The end and what minutes are charged to: our clock, not Vobiz's Duration (unit unverified, so not read).
      // The end report may still charge a call with no connection recorded, never past this.
      const hungUpAt = new Date();
      const ended = await tx
        .update(calls)
        .set({ status: "ended", endedAt: hungUpAt })
        .where(
          and(
            eq(calls.channel, "phone"),
            eq(calls.providerCallId, fields.CallUUID!),
            eq(calls.status, "in_progress"),
          ),
        )
        .returning({
          id: calls.id,
          channel: calls.channel,
          connectedAt: calls.connectedAt,
        });
      for (const call of ended)
        await chargeCallMinutes(tx, found.org, call, hungUpAt);
    });
  return Response.json({ status: "received" });
}

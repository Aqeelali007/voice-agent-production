import { randomUUID } from "node:crypto";

import { and, eq, isNull, ne } from "drizzle-orm";
import { z } from "zod";

import { agents, agentVersions, calls, phoneNumbers } from "@/db/schema";
import { publicBaseUrl } from "@/env";
import { audit } from "@/server/agents/agents";
import { STATUS_INFO } from "@/server/agents/lifecycle";
import { overLimit } from "@/server/rate-limit";
import {
  callbackSignature,
  checkCallbackSignature,
} from "@/server/runtime/session";
import {
  callAllowance,
  closeUnconnectedCalls,
} from "@/server/telephony/call-minutes";
import {
  numberLive,
  telephonyProblem,
  vobizAccount,
} from "@/server/telephony/telephony";
import {
  ANSWER_PATH,
  HANGUP_PATH,
  maskCaller,
  toE164,
  vobizRequest,
} from "@/server/telephony/vobiz";
import { placeVoicelinkCall } from "@/server/telephony/voicelink-calls";
import { callerKey } from "@/server/telephony/caller-key";
import { type OrgScope, withOrg } from "@/server/tenancy";
import { canManage } from "@/server/workspace";

// Calls the agent places (SPEC telephony T3), and our signed callback addresses. Vobiz signs a callback over our
// address without its query, so the query that says which workspace and call it is for carries our own signature
// (RUNTIME_SECRET), bound to what the callback is for.

export type CallbackPurpose = "answer" | "transfer" | "transfer-result" | "kyc"; // a sub-account's KYC webhook: the second id is the telephony account's

/** Our public address for one call's Vobiz callback: `path` with the workspace, the call and our signature. */
export function callbackUrl(
  path: string,
  purpose: CallbackPurpose,
  org: string,
  call: string,
) {
  const query = new URLSearchParams({
    o: org,
    call,
    sig: callbackSignature(purpose, org, call),
  });
  return `${publicBaseUrl()}${path}?${query}`;
}

const Uuid = z.uuid();

/** The workspace and call a callback's query names, if we signed it for `purpose`; undefined otherwise. */
export function callbackOf(query: URLSearchParams, purpose: CallbackPurpose) {
  const org = query.get("o") ?? "";
  const call = query.get("call") ?? "";
  const sig = query.get("sig") ?? "";
  if (!Uuid.safeParse(org).success || !Uuid.safeParse(call).success)
    return undefined;
  return checkCallbackSignature(purpose, org, call, sig)
    ? { org, call }
    : undefined;
}

const NO_NUMBER =
  "Give this agent a phone number first (above): its calls go out from that number.";
const OFFLINE =
  "Put the agent online first: its calls are answered by the version in use.";

const MANAGERS_ONLY = "Only the workspace's owners and admins can place calls.";

/** Why this person can't have the agent place a call now, in words; undefined when they can. */
export function outboundProblem(
  scope: OrgScope,
  agent: { hasNumber: boolean; online: boolean },
) {
  if (!canManage(scope)) return MANAGERS_ONLY;
  return (
    telephonyProblem() ??
    (!agent.hasNumber ? NO_NUMBER : !agent.online ? OFFLINE : undefined)
  );
}

const PlaceInput = z.strictObject({
  to: z.string().max(40),
  consent: z.literal(true, {
    error: "Confirm that you have this person's consent to be called.",
  }),
});

const UNCONFIRMED =
  "Vobiz didn't confirm the call, and it may still ring. Check Calls before trying again.";

/** Why Vobiz refused to place the call, in words; never its response, which isn't shown or logged. */
function placeFailure(status: number) {
  if (status === 401)
    return "Vobiz didn't accept the workspace's account details. Check them on Phone numbers.";
  if (status === 402)
    return "The Vobiz account's balance is too low to place calls.";
  if (status === 429)
    return "Vobiz is busy with this account's other calls. Try again in a minute.";
  return `Vobiz couldn't place the call (error ${status}). Check the number, and that the agent's number belongs to the Vobiz account.`;
}

/**
 * Places a call from the agent's number to `to`: the call's record first, then Vobiz's make-call. Vobiz then asks
 * our answer address (signed for this call) how to answer it, and the agent talks once the person picks up. A
 * clear refusal marks the call failed and says why, unless it was answered anyway. Without a clear result (no reply,
 * or a 5xx) the call stays as it is: it may still ring. If no answer or hang-up comes, closeUnconnectedCalls closes it.
 * Owners and admins only; consent is required; 20 an hour per person.
 */
export async function placeCall(
  scope: OrgScope,
  agentId: string,
  input: unknown,
): Promise<{ error?: string; callId?: string }> {
  if (!canManage(scope)) return { error: MANAGERS_ONLY };
  const parsed = PlaceInput.safeParse(input);
  if (!parsed.success)
    return { error: parsed.error.issues[0]?.message ?? "Check the fields." };
  const to = toE164(parsed.data.to);
  if (!to)
    return {
      error: "Type the number with its country code, like +91 98480 12345.",
    };
  const [line] = await withOrg(scope.organizationId, (tx) =>
    tx
      .select({ provider: phoneNumbers.provider })
      .from(phoneNumbers)
      .where(eq(phoneNumbers.agentId, agentId)),
  );
  if (line?.provider === "voicelink")
    return placeVoicelinkCall(scope, agentId, to);
  const problem = telephonyProblem();
  if (problem) return { error: problem };
  const account = await vobizAccount(scope.organizationId);
  if (!account)
    return {
      error: "Connect the workspace's Vobiz account first, on Phone numbers.",
    };
  const limited = await overLimit("telephony.call", scope.userId);
  if (limited) return { error: limited };

  const org = scope.organizationId;
  const id = randomUUID();
  const masked = maskCaller(to);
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
      })
      .from(agents)
      .leftJoin(agentVersions, eq(agentVersions.id, agents.deployedVersionId))
      .leftJoin(phoneNumbers, eq(phoneNumbers.agentId, agents.id))
      .where(and(eq(agents.id, agentId), ne(agents.status, "ARCHIVED")));
    if (!agent) return "This agent doesn't exist.";
    if (!agent.from) return NO_NUMBER;
    if (
      !numberLive({
        managed: agent.managed ?? false,
        status: agent.numberStatus ?? "active",
        paidThrough: agent.paidThrough,
      })
    )
      return "The agent's number isn't active: its rent is unpaid or it's being released.";
    if (!agent.versionId || STATUS_INFO[agent.status].group !== "online")
      return OFFLINE;
    if (agent.from === to) return "That's the agent's own number.";
    // On a line from us the call is paid from credits: it needs the minimum to start, and Vobiz ends it when
    // they'd run out (time_limit below).
    const allowance = account.managed
      ? await callAllowance(tx, org)
      : undefined;
    if (allowance && "error" in allowance) return allowance.error;
    await tx.insert(calls).values({
      id,
      organizationId: org,
      agentId,
      versionId: agent.versionId,
      channel: "phone",
      direction: "outbound",
      mode: "voice",
      caller: masked, // never the full number
      callerKey: callerKey(org, to),
      userId: scope.userId, // who placed it
    });
    return {
      from: agent.from,
      timeLimit: allowance?.seconds,
    };
  });
  if (typeof placed === "string") return { error: placed };

  const status = await vobizRequest(account, "POST", "Call/", {
    from: placed.from,
    to,
    answer_url: callbackUrl(ANSWER_PATH, "answer", org, id),
    answer_method: "POST",
    hangup_url: callbackUrl(HANGUP_PATH, "answer", org, id),
    hangup_method: "POST",
    // Own Vobiz account: no time_limit. The runtime ends the agent's part at its call limit, and a call handed to a
    // person may go on (Vobiz's default, 4 hours, still applies; the person's leg is capped by the Dial's timeLimit).
    // A line from us: at most the minutes the credits cover.
    ...(placed.timeLimit ? { time_limit: placed.timeLimit } : {}),
  });
  if (status !== undefined && status >= 200 && status < 300) {
    await withOrg(org, (tx) =>
      audit(
        tx,
        scope,
        "telephony.call_placed",
        id,
        { agentId, to: masked },
        "call",
      ),
    );
    console.info(`vobiz: call ${id} placed`);
    return { callId: id };
  }
  if (status !== undefined && status < 500) {
    const error = placeFailure(status);
    const [failed] = await withOrg(org, (tx) =>
      tx
        .update(calls)
        .set({ status: "failed", endedAt: new Date(), failureReason: error })
        .where(
          and(
            eq(calls.id, id),
            eq(calls.status, "in_progress"),
            isNull(calls.providerCallId),
            isNull(calls.connectedAt),
          ),
        )
        .returning({ id: calls.id }),
    );
    if (failed) {
      console.warn(`vobiz: call ${id} not placed (${status})`);
      return { error };
    }
    // Vobiz refused it, yet called back about it: it did place the call.
  }
  console.warn(`vobiz: call ${id} unconfirmed (${status ?? "no reply"})`);
  return { error: UNCONFIRMED };
}

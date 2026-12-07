import { eq } from "drizzle-orm";
import { after, NextResponse } from "next/server";

import { agents, agentVersions, calls, phoneNumbers } from "@/db/schema";
import { runtimePublicWsUrl } from "@/env";
import { summarize } from "@/server/calls/calls";
import { fail } from "@/server/runtime/http";
import { phoneSessionToken, type Session } from "@/server/runtime/session";
import { FORBIDDEN, verifiedCall, xml } from "@/server/telephony/inbound";
import { callbackUrl } from "@/server/telephony/outbound";
import { vobizAccount } from "@/server/telephony/telephony";
import {
  settled,
  type TransferRecord,
  withTransferOutcome,
} from "@/server/telephony/transfer-record";
import {
  type CallbackFields,
  dialXml,
  HANGUP_XML,
  maskCaller,
  streamXml,
  toE164,
  TRANSFER_PATH,
  TRANSFER_RESULT_PATH,
  vobizRequest,
} from "@/server/telephony/vobiz";
import { withOrg } from "@/server/tenancy";

// Handing a phone call to a person (SPEC telephony T3; contracts C3 and C4 with services/voice).
//
// The runtime asks (POST /api/runtime/telephony/transfer); we tell Vobiz to move the caller's leg to our transfer
// address, which dials the agent spec's hand-off number. Vobiz runs that XML at once, which ends the caller's
// <Stream>, so the runtime's session ends there ("handoff"). The Dial reports to transfer-result: "answer" or
// "connected" means a person has the call; a Dial that fails (busy, no answer…) sends the caller back to the agent
// with a new stream whose token says `resume: "transfer_failed"`, once, and that session's report is added to the
// call's. The record is calls.transfer; the number is kept masked. The call stays in progress throughout: Vobiz's
// hangup callback, or the agent's later session, ends it.

const FAILED_DIALS: Record<string, string> = {
  busy: "The team's line was busy.",
  "no-answer": "No one from the team answered.",
  timeout: "No one from the team answered in time.",
  failed: "The call to the team didn't connect.",
  cancel: "The caller hung up before anyone answered.",
};
const DEADLINE_MARGIN_SECS = 30; // past max_wait_secs, a transfer with no result has failed
const PERSON_LEG_MAX_SECS = 3600; // the person's leg, when the agent has no call limit

const phoneOnly = (session: Session) =>
  session.channel === "phone" && session.call ? session.call : undefined;

const stateOf = (t: TransferRecord) => ({
  state: t.state,
  ...(t.reason && { reason: t.reason }),
});

/**
 * The hand-off number to dial, in E.164, from the agent's spec (never from a request or the model); undefined when
 * it isn't a phone number Vobiz can dial or it's the agent's own number.
 */
function destinationOf(
  handoff: { enabled: boolean; destination?: string } | undefined,
  own: string | null,
) {
  const number = handoff?.enabled ? toE164(handoff.destination) : undefined;
  return number && number !== own ? number : undefined;
}

/**
 * Contract C3, POST: starts the transfer to the agent spec's hand-off number (never one from the request), once
 * per call: a repeat answers with the transfer's state. {state: "dialing"}, or {state: "failed", reason}. If Vobiz
 * doesn't answer in time the transfer may still be happening, so it stays "dialing" until the Dial's result (or
 * its deadline) says otherwise.
 */
export async function startTransfer(session: Session) {
  const id = phoneOnly(session);
  if (!id) return fail(403, "Only phone calls can be transferred.");
  if (session.carrier === "voicelink")
    return fail(409, "VoiceLink calls can't be transferred.");
  const account = await vobizAccount(session.org);
  if (!account)
    return fail(409, "The workspace's Vobiz account isn't connected.");
  const prepared = await withOrg(session.org, async (tx) => {
    const [call] = await tx
      .select({
        status: calls.status,
        uuid: calls.providerCallId,
        transfer: calls.transfer,
        spec: agentVersions.spec,
        own: phoneNumbers.number,
      })
      .from(calls)
      .innerJoin(agentVersions, eq(agentVersions.id, calls.versionId))
      .leftJoin(phoneNumbers, eq(phoneNumbers.agentId, calls.agentId))
      .where(eq(calls.id, id))
      .for("update", { of: calls });
    if (!call) return fail(404, "This call isn't in this workspace.");
    const current = call.transfer as TransferRecord | null;
    if (current) return NextResponse.json(stateOf(settled(current))); // the runtime asked again
    if (call.status !== "in_progress" || !call.uuid)
      return fail(409, "The call isn't live on the phone line.");
    const handoff = call.spec?.handoff;
    const destination = destinationOf(handoff, call.own);
    if (!handoff || !destination)
      return fail(
        409,
        "The agent's hand-off number isn't a phone number with its country code (other than the agent's own), so the call can't be transferred.",
      );
    const now = Date.now();
    const record: TransferRecord = {
      state: "dialing", // before Vobiz asks our transfer address, which only dials a transfer that's dialing
      started_at: new Date(now).toISOString(),
      deadline_at: new Date(
        now + (handoff.max_wait_secs + DEADLINE_MARGIN_SECS) * 1000,
      ).toISOString(),
      destination: maskCaller(destination),
      team: handoff.team ?? null,
    };
    await tx.update(calls).set({ transfer: record }).where(eq(calls.id, id));
    return { uuid: call.uuid };
  });
  if (prepared instanceof Response) return prepared;

  const status = await vobizRequest(
    account,
    "POST",
    `Call/${encodeURIComponent(prepared.uuid)}/`,
    {
      legs: "aleg",
      aleg_url: callbackUrl(TRANSFER_PATH, "transfer", session.org, id),
      aleg_method: "POST",
    },
  );
  if (status === undefined) {
    // Timed out or unreachable: Vobiz may still have moved the caller. The Dial's result, or the deadline, decides.
    console.warn(`vobiz: call ${id} transfer unconfirmed`);
    return NextResponse.json({ state: "dialing" });
  }
  if (status >= 200 && status < 300) {
    console.info(`vobiz: call ${id} transferring`);
    return NextResponse.json({ state: "dialing" });
  }
  const reason =
    status === 404
      ? "The call had already ended."
      : `Vobiz couldn't transfer the call (error ${status}).`;
  console.warn(`vobiz: call ${id} not transferred (${status})`);
  await withOrg(session.org, async (tx) => {
    const [row] = await tx
      .select({ transfer: calls.transfer })
      .from(calls)
      .where(eq(calls.id, id))
      .for("update");
    const current = row?.transfer as TransferRecord | null | undefined;
    if (current?.state === "dialing")
      await tx
        .update(calls)
        .set({
          transfer: {
            ...current,
            state: "failed",
            reason,
            ended_at: new Date().toISOString(),
          },
        })
        .where(eq(calls.id, id));
  });
  return NextResponse.json({ state: "failed", reason }); // the runtime, still connected, says so itself
}

/** Contract C3, GET: the transfer's state now, {state, reason?} (one past its deadline has failed). */
export async function transferState(session: Session) {
  const id = phoneOnly(session);
  if (!id) return fail(403, "Only phone calls can be transferred.");
  const [row] = await withOrg(session.org, (tx) =>
    tx.select({ transfer: calls.transfer }).from(calls).where(eq(calls.id, id)),
  );
  const transfer = row?.transfer as TransferRecord | null | undefined;
  if (!transfer) return fail(404, "No transfer has started on this call.");
  return NextResponse.json(stateOf(settled(transfer)));
}

/**
 * Contract C4: hangs the call up on Vobiz (the runtime's safeguard after its "stop"). Idempotent: a call Vobiz no
 * longer has counts as hung up. A call a person has, or is being put through to, is never hung up here; a transfer
 * still "dialing" past its deadline has failed (and is recorded so) and no longer stops it.
 */
export async function hangUpCall(session: Session) {
  const id = phoneOnly(session);
  if (!id) return fail(403, "Only phone calls can be hung up.");
  // VoiceLink has no hang-up API: the runtime closing its socket ends the call.
  if (session.carrier === "voicelink")
    return NextResponse.json({ ok: true, hung_up: false });
  const call = await withOrg(session.org, async (tx) => {
    const [row] = await tx
      .select({ uuid: calls.providerCallId, transfer: calls.transfer })
      .from(calls)
      .where(eq(calls.id, id))
      .for("update");
    if (!row) return undefined;
    const before = row.transfer as TransferRecord | null;
    const transfer = before && settled(before);
    if (transfer && transfer !== before)
      await tx.update(calls).set({ transfer }).where(eq(calls.id, id));
    return { uuid: row.uuid, transfer };
  });
  if (!call) return fail(404, "This call isn't in this workspace.");
  const state = call.transfer?.state;
  if (!call.uuid || state === "dialing" || state === "answered")
    return NextResponse.json({ ok: true, hung_up: false });
  const account = await vobizAccount(session.org);
  if (!account)
    return fail(409, "The workspace's Vobiz account isn't connected.");
  const status = await vobizRequest(
    account,
    "DELETE",
    `Call/${encodeURIComponent(call.uuid)}/`,
  );
  if (status === 204 || status === 200 || status === 404)
    return NextResponse.json({ ok: true, hung_up: true });
  console.warn(`vobiz: call ${id} not hung up (${status ?? "unreachable"})`);
  return fail(502, "Vobiz didn't hang the call up.");
}

/**
 * Vobiz asks how to continue the caller's leg we transferred: a Dial to the agent spec's hand-off number from the
 * agent's own number, timed by the hand-off's max_wait_secs, the person's leg capped by the agent's call limit (an
 * hour without one), reporting to transfer-result. If it can't be dialled now (the number changed, the transfer
 * isn't dialing), the caller goes back to the agent rather than being hung up on.
 */
export async function transferXml(headers: Headers, query: URLSearchParams) {
  const found = await verifiedCall(query, "transfer", TRANSFER_PATH, headers);
  if (!found) {
    console.warn("vobiz transfer: refused an unverified request");
    return FORBIDDEN();
  }
  const [call] = await withOrg(found.org, (tx) =>
    tx
      .select({
        transfer: calls.transfer,
        spec: agentVersions.spec,
        from: phoneNumbers.number,
      })
      .from(calls)
      .innerJoin(agentVersions, eq(agentVersions.id, calls.versionId))
      .leftJoin(phoneNumbers, eq(phoneNumbers.agentId, calls.agentId))
      .where(eq(calls.id, found.call)),
  );
  const handoff = call?.spec?.handoff;
  const number = destinationOf(handoff, call?.from ?? null);
  const transfer = call?.transfer as TransferRecord | null | undefined;
  if (transfer?.state !== "dialing" || !number || !call?.from || !handoff) {
    console.warn(`vobiz transfer: call ${found.call} can't be dialled now`);
    return backToAgent(found, "The transfer couldn't be dialled.");
  }
  return xml(
    dialXml({
      callerId: call.from,
      number,
      timeoutSecs: handoff.max_wait_secs,
      timeLimitSecs: call.spec?.call_limit?.max_seconds ?? PERSON_LEG_MAX_SECS,
      resultUrl: callbackUrl(
        TRANSFER_RESULT_PATH,
        "transfer-result",
        found.org,
        found.call,
      ),
    }),
  );
}

/**
 * The Dial's callbacks. Live events (DialAction): "answer"/"connected" mean a person has the call. The final
 * result (DialStatus): "completed" was a person's call, now over, so the caller's leg hangs up; anything else
 * failed, and the caller goes back to the agent on a new stream (resume: "transfer_failed").
 */
export async function transferResult(
  fields: CallbackFields,
  headers: Headers,
  query: URLSearchParams,
) {
  const found = await verifiedCall(
    query,
    "transfer-result",
    TRANSFER_RESULT_PATH,
    headers,
  );
  if (!found) {
    console.warn("vobiz transfer-result: refused an unverified request");
    return FORBIDDEN();
  }
  const action = fields.DialAction?.toLowerCase();
  if (action) {
    if (action === "answer" || action === "connected")
      await settle(found.org, found.call, { state: "answered" });
    return Response.json({ status: "received" }); // Vobiz wants no XML here
  }
  const status = fields.DialStatus?.toLowerCase();
  if (!status) return Response.json({ status: "received" });
  if (status === "completed") {
    await settle(found.org, found.call, { state: "answered", over: true });
    return xml(HANGUP_XML); // the person's call is over
  }
  if (status === "cancel") {
    // the caller hung up before anyone answered: nobody to send back
    await settle(found.org, found.call, {
      state: "failed",
      reason: FAILED_DIALS.cancel!,
      resume: false,
    });
    return xml(HANGUP_XML);
  }
  return backToAgent(
    found,
    FAILED_DIALS[status] ?? "The transfer didn't go through.",
  );
}

/**
 * Records the transfer as failed and sends the caller back to the agent on a new stream: only the first time it
 * fails (a repeat gets a hang-up, never a second token) and only while the call is in progress.
 */
async function backToAgent(
  found: { org: string; call: string; account: { connectedBy: string | null } },
  reason: string,
) {
  const ws = runtimePublicWsUrl();
  const result = await settle(found.org, found.call, {
    state: "failed",
    reason,
    resume: Boolean(ws),
  });
  const user =
    result && (result.userId ?? found.account.connectedBy ?? result.createdBy);
  if (!result?.resumedNow || !ws || !user) {
    console.warn(`vobiz transfer: call ${found.call} not sent back`);
    return xml(HANGUP_XML);
  }
  const token = phoneSessionToken({
    id: found.call,
    org: found.org,
    user,
    agent: result.agentId,
    version: result.versionId,
    maxSeconds: result.maxSeconds,
    resume: "transfer_failed",
  });
  console.info(`vobiz transfer: call ${found.call} back to the agent`);
  return xml(streamXml(`${ws}/vobiz/ws?token=${token}`));
}

/**
 * Records the transfer's outcome once (repeats change nothing) and adds its event to the call's, under the row's
 * lock. `resumedNow`: this failure is the one that sends the caller back (the first, while the call is live).
 */
async function settle(
  org: string,
  id: string,
  outcome: Parameters<typeof settleRecord>[2],
) {
  const result = await settleRecord(org, id, outcome);
  const user = result && (result.userId ?? result.createdBy);
  // The call is final for the business once the transfer is answered or failed for good (not while the caller
  // goes back to the agent, whose own report does it): its record actions run now, once.
  if (result && user && !result.over && !result.resumedNow) {
    const session: Session = {
      sid: id,
      org,
      user,
      agent: result.agentId,
      version: result.versionId,
      exp: Math.floor(Date.now() / 1000) + 600,
      channel: "phone",
      call: id,
    };
    const run = () =>
      summarize(session, { recordsOnly: true }).catch(() =>
        console.warn(`call ${id}: record actions after the transfer failed`),
      );
    try {
      after(run);
    } catch {
      void run(); // outside a request (tests): just start it
    }
  }
  return result;
}

async function settleRecord(
  org: string,
  id: string,
  outcome:
    | { state: "answered"; over?: boolean } // over: the person's call has ended
    | { state: "failed"; reason: string; resume: boolean },
) {
  return withOrg(org, async (tx) => {
    const [row] = await tx
      .select({
        status: calls.status,
        events: calls.events,
        transfer: calls.transfer,
        userId: calls.userId,
        agentId: calls.agentId,
        versionId: calls.versionId,
        createdBy: agents.createdBy,
        spec: agentVersions.spec,
      })
      .from(calls)
      .innerJoin(agents, eq(agents.id, calls.agentId))
      .innerJoin(agentVersions, eq(agentVersions.id, calls.versionId))
      .where(eq(calls.id, id))
      .for("update", { of: calls });
    const current = row?.transfer as TransferRecord | null | undefined;
    if (!row || !current) return undefined;
    const now = new Date().toISOString();
    let transfer = current;
    if (current.state === "dialing")
      transfer =
        outcome.state === "failed"
          ? {
              ...current,
              state: "failed",
              reason: outcome.reason,
              ended_at: now,
            }
          : { ...current, state: "answered" };
    if (
      outcome.state === "answered" &&
      outcome.over &&
      transfer.state === "answered"
    )
      transfer = { ...transfer, ended_at: transfer.ended_at ?? now };
    const resumedNow =
      outcome.state === "failed" &&
      outcome.resume &&
      transfer.state === "failed" &&
      !current.resumed &&
      row.status === "in_progress";
    if (resumedNow) transfer = { ...transfer, resumed: true };
    if (transfer !== current)
      await tx
        .update(calls)
        .set({
          transfer,
          ...(row.events && {
            events: withTransferOutcome(row.events, transfer),
          }),
        })
        .where(eq(calls.id, id));
    return {
      resumedNow,
      over: outcome.state === "answered" && Boolean(outcome.over),
      userId: row.userId,
      createdBy: row.createdBy,
      agentId: row.agentId,
      versionId: row.versionId,
      maxSeconds: row.spec?.call_limit?.max_seconds,
    };
  });
}

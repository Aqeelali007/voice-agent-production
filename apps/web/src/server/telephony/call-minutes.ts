import {
  and,
  count,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
} from "drizzle-orm";

import { calls, creditBalances, telephonyAccounts } from "@/db/schema";
import { callMinBalanceMinutes, callPricePaisePerMinute } from "@/env";
import { formatPaise } from "@/lib/credits";
import { spendCreditsUpTo } from "@/server/billing/credits";
import type { TransferRecord } from "@/server/telephony/transfer-record";
import { VOBIZ_MAX_SECONDS } from "@/server/telephony/vobiz";
import { type Tx, withOrg } from "@/server/tenancy";

// Call minutes on platform-supplied (managed) lines, paid from the workspace's credits: one all-in price per started
// minute, from when the call's runtime session connected until the call was finalised. A workspace's own Vobiz
// account and browser test calls are never charged.

export const CALL_PRICE_HELP =
  "Calls on numbers from us aren't set up yet. Add CALL_PRICE_PAISE_PER_MINUTE (paise per minute) to the repo's .env, then restart the dashboard.";

export const PENDING_MS = 10 * 60 * 1000; // a placed call is answered within this, or not at all
const UNANSWERED_MS = PENDING_MS + 5 * 60 * 1000; // past that, with room to spare: a placed call nobody answered

/** Minutes charged for a call that lasted `ms`: every started minute; nothing for a call that never connected. */
export const billedMinutes = (ms: number) =>
  ms > 0 ? Math.ceil(ms / 60_000) : 0;

/** The price and minimum to start a call, for Settings and the agent's Answer calls tab; undefined until set. */
export function callPricing() {
  const paisePerMinute = callPricePaisePerMinute();
  if (!paisePerMinute) return undefined;
  const minMinutes = callMinBalanceMinutes();
  return {
    paisePerMinute,
    minMinutes,
    text: `Calls cost ${formatPaise(paisePerMinute)} a minute from your credits, charged per started minute. A call starts only with at least ${formatPaise(minMinutes * paisePerMinute)} (${minMinutes} minutes) of credits.`,
  };
}

/** Whether the call's own carrier's account is ours: the carrier is stored on the call row (null: Vobiz). */
const managed = async (tx: Tx, callId: string) => {
  const [call] = await tx
    .select({ carrier: calls.carrier })
    .from(calls)
    .where(eq(calls.id, callId));
  const [account] = await tx
    .select({ managed: telephonyAccounts.managed })
    .from(telephonyAccounts)
    .where(eq(telephonyAccounts.provider, call?.carrier ?? "vobiz"));
  return account?.managed === true;
};

/**
 * Whether a call may start on the workspace's managed line now: the longest it can last, or why not. Fails closed
 * while no price is set. Each call already in progress holds back the minimum (one with no connection recorded only
 * for its first 10 minutes), so calls started together can't each count on the whole balance; the balance row is locked
 * until `tx` (inside withOrg, the one that inserts the call's row) ends, so two starts can't both see it. `except`: a
 * call Vobiz asks about again (its CallUUID).
 */
export async function callAllowance(
  tx: Tx,
  organizationId: string,
  except?: string,
): Promise<{ error: string } | { seconds: number }> {
  const pricing = callPricing();
  if (!pricing) return { error: CALL_PRICE_HELP };
  const [balance] = await tx
    .select({ paise: creditBalances.paise })
    .from(creditBalances)
    .where(eq(creditBalances.organizationId, organizationId))
    .for("update");
  const [live] = await tx
    .select({ calls: count() })
    .from(calls)
    .where(
      and(
        eq(calls.organizationId, organizationId),
        eq(calls.channel, "phone"),
        eq(calls.status, "in_progress"),
        or(
          isNotNull(calls.connectedAt),
          gte(calls.startedAt, new Date(Date.now() - PENDING_MS)),
        ),
        except
          ? or(isNull(calls.providerCallId), ne(calls.providerCallId, except))
          : undefined,
      ),
    );
  const need = pricing.minMinutes * pricing.paisePerMinute;
  const available = (balance?.paise ?? 0) - (live?.calls ?? 0) * need;
  if (available < need)
    return {
      error: `Not enough credits for a call: calls on numbers from us need at least ${formatPaise(need)} (${pricing.minMinutes} minutes) free for each call at once. Add credits in Billing.`,
    };
  return {
    seconds: Math.min(
      VOBIZ_MAX_SECONDS,
      Math.floor(available / pricing.paisePerMinute) * 60,
    ),
  };
}

/**
 * Closes the workspace's phone calls (on any account) with no connection recorded that can't be live any more: their
 * hang-up was lost. A placed call nobody answered (no CallUUID, so no stream token was ever given out) closes after
 * 15 minutes. An incoming or answered one may be live with its start report lost, so it closes only after
 * STALE_CALL_MS, once Vobiz has ended it. They cost nothing. First in the transaction that starts a call, so it's
 * kept if that call is refused, and call rows are locked before the balance, as in hangupCall and endCall. It skips
 * rows locked elsewhere (the next call closes them), so it never waits for one, and rechecks each as it closes it.
 */
// shortcut: reads the workspace's older calls on each call; index those in progress once workspaces have many.
export async function closeUnconnectedCalls(tx: Tx, organizationId: string) {
  const startedBefore = (ms: number) =>
    lt(calls.startedAt, new Date(Date.now() - ms));
  const over = and(
    eq(calls.organizationId, organizationId),
    eq(calls.channel, "phone"),
    eq(calls.status, "in_progress"),
    isNull(calls.connectedAt),
    or(
      and(isNull(calls.providerCallId), startedBefore(UNANSWERED_MS)),
      startedBefore(STALE_CALL_MS),
    ),
  );
  await tx
    .update(calls)
    .set({
      status: "failed",
      endedAt: new Date(),
      failureReason:
        "No connection or hang-up was ever reported for this call, so it was closed when a later call started.",
    })
    .where(
      and(
        over,
        inArray(
          calls.id,
          tx
            .select({ id: calls.id })
            .from(calls)
            .where(over)
            .for("update", { skipLocked: true }),
        ),
      ),
    );
}

/**
 * Charges a phone call's minutes, once (`call_minutes:<call id>`), in the transaction that finalises it: from the
 * runtime session's first connection to `endedAt`, our own clock. Only on a managed line. What the balance can't
 * cover is left unbilled, noted on the entry and in the log (without numbers or tokens).
 */
export async function chargeCallMinutes(
  tx: Tx,
  organizationId: string,
  call: { id: string; channel: string; connectedAt: Date | null },
  endedAt: Date,
) {
  if (call.channel !== "phone" || !call.connectedAt) return;
  if (!(await managed(tx, call.id))) return;
  const minutes = billedMinutes(endedAt.getTime() - call.connectedAt.getTime());
  if (!minutes) return;
  const price = callPricePaisePerMinute();
  if (!price) {
    // Calls are refused without a price; one that slipped through (price removed mid-call) isn't billed.
    console.warn(`call minutes: call ${call.id} not charged, no price set`);
    return;
  }
  const paise = minutes * price;
  const { spentPaise, duplicate } = await spendCreditsUpTo(
    {
      organizationId,
      paise,
      kind: "call_minutes",
      key: `call_minutes:${call.id}`,
      reference: call.id,
      description: `Call, ${minutes} min`,
    },
    tx,
  );
  if (!duplicate && spentPaise < paise)
    console.warn(
      `call minutes: call ${call.id} charged ${spentPaise} of ${paise} paise, not enough credits`,
    );
}

const FIRST_REPORT_MS = 2 * 60 * 1000; // the runtime stopped retrying the first session's end report well before this
const STREAM_CLOSE_MS = 5_000; // after a failed transfer's result, by when the first session's stream has closed

/**
 * When a call whose start report was lost connected, from its end report's `seconds` (how long that session was
 * connected). Always the latest time that fits what we know, so the customer is never overcharged: not before the
 * session's token was made (`tokenAt`, the answer: never the ringing), not after `endedAt` (the call's known end, by
 * our own clock), and not after the first session asked for a transfer, which it did while connected. Null while the
 * first session's report can still come, which the later one (`later`: back from a failed transfer) leaves it to: a
 * charge can't be corrected afterwards.
 */
export function connectionFromReport(
  seconds: number,
  call: {
    startedAt: Date;
    endedAt: Date;
    transfer: TransferRecord | null;
    tokenAt: number;
    later: boolean;
  },
) {
  const { transfer } = call;
  const end = call.endedAt.getTime();
  const asked = transfer ? Date.parse(transfer.started_at) : end;
  const back =
    transfer?.resumed && transfer.ended_at
      ? Date.parse(transfer.ended_at)
      : undefined;
  if (call.later) {
    const firstIsLost =
      transfer?.first_reported ||
      (back !== undefined && Date.now() > back + FIRST_REPORT_MS);
    return firstIsLost ? new Date(Math.min(end, asked)) : null;
  }
  const left = back === undefined ? end : Math.min(end, back + STREAM_CLOSE_MS);
  const latest = Math.min(left - Math.floor(seconds * 1000), asked);
  return new Date(
    Math.min(end, Math.max(latest, call.startedAt.getTime(), call.tokenAt)),
  );
}

// Past Vobiz's own limit, with room for late callbacks: a call still in progress then lost its hang-up callback.
export const STALE_CALL_MS = VOBIZ_MAX_SECONDS * 1000 + 15 * 60 * 1000;

/**
 * Closes a managed phone call whose hang-up never reached us (the daily job), and charges it, conservatively for
 * the customer: only to the latest time we have evidence it was alive (its connection, a transfer's start or end,
 * an end already recorded), never more than Vobiz's 4 hours. False when it isn't such a call (any more).
 */
export async function closeStaleCall(
  organizationId: string,
  id: string,
  now = new Date(),
  /** Close it this long after its connection, with this reason (a call past its own limit: calls.ts closeLostCalls). */
  lost?: { afterMs: number; reason: string },
) {
  return withOrg(organizationId, async (tx) => {
    const [call] = await tx
      .select({
        channel: calls.channel,
        status: calls.status,
        connectedAt: calls.connectedAt,
        endedAt: calls.endedAt,
        transfer: calls.transfer,
      })
      .from(calls)
      .where(eq(calls.id, id))
      .for("update");
    const from = call?.connectedAt?.getTime();
    if (
      !call ||
      call.status !== "in_progress" ||
      from === undefined ||
      from > now.getTime() - (lost?.afterMs ?? STALE_CALL_MS)
    )
      return false;
    const transfer = call.transfer as TransferRecord | null;
    const seen = [
      call.endedAt?.toISOString(),
      transfer?.started_at,
      transfer?.ended_at,
    ]
      .map((at) => (at ? Date.parse(at) : NaN))
      .filter(Number.isFinite);
    const aliveUntil = new Date(
      Math.min(Math.max(from, ...seen), from + VOBIZ_MAX_SECONDS * 1000),
    );
    await tx
      .update(calls)
      .set({
        status: "ended",
        endedAt: aliveUntil,
        failureReason:
          lost?.reason ??
          "Closed by the daily check: Vobiz never told us the call hung up. Charged only for the time we know it lasted.",
      })
      .where(eq(calls.id, id));
    await chargeCallMinutes(
      tx,
      organizationId,
      { id, channel: call.channel, connectedAt: call.connectedAt },
      aliveUntil,
    );
    return true;
  });
}

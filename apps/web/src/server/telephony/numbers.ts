import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { z } from "zod";

import { db } from "@/db";
import {
  auditLogs,
  type KycStatus,
  organizations,
  type TelephonyProvider,
  phoneNumbers,
  telephonyAccounts,
  telephonyCredentials,
  users,
} from "@/db/schema";
import {
  callPricePaisePerMinute,
  numberMonthlyPaise,
  publicBaseUrl,
  vobizParent,
} from "@/env";
import { formatPaise } from "@/lib/credits";
import { audit } from "@/server/agents/agents";
import { spendCredits } from "@/server/billing/credits";
import { sealSecret } from "@/server/integrations/secrets";
import { overLimit } from "@/server/rate-limit";
import { closeStaleCall } from "@/server/telephony/call-minutes";
import { readLimited } from "@/server/request-body";
import { callbackOf, callbackUrl } from "@/server/telephony/outbound";
import { telephonyProblem, vobizUrls } from "@/server/telephony/telephony";
import { KYC_WEBHOOK_PATH, toE164 } from "@/server/telephony/vobiz";
import {
  assignToSubAccount,
  attachApplication,
  createApplication,
  createSubAccount,
  getKycStatus,
  kycWebhookSigned,
  numberOwner,
  startKycSession,
  stockNumbers,
  unassignFromSubAccount,
} from "@/server/telephony/vobiz-partner";
import {
  freePending,
  heldHere,
  markAssigned,
  masked,
  systemAudit,
} from "@/server/telephony/rental";
import { releaseDid } from "@/server/telephony/voicelink";
import { freeStockNumber } from "@/server/telephony/voicelink-stock";
import {
  retryVoicelinkSetup,
  lowerVoicelinkChannels,
  settleVoicelinkPending,
} from "@/server/telephony/voicelink-numbers";
import { type OrgScope, withOrg } from "@/server/tenancy";
import { canManage } from "@/server/workspace";

// Platform-supplied numbers (SPEC: "Platform-supplied numbers"). Our parent Vobiz account creates the workspace's
// sub-account, Vobiz verifies the person (KYC, on its own page), and the workspace rents a number from our stock (the
// parent's own numbers, which the admin buys in Vobiz's portal) at one flat monthly price from its credits: the first
// month when picked, then each month on its renewal date. Given back, or unpaid on that date, it stops being the
// workspace's at once and goes back to stock once Vobiz lets the sub-account give it up. The app never buys or
// releases a number on Vobiz.

export const KYC_RETURN_PATH = "/settings/phone-line/kyc-return";

const MANAGERS_ONLY = {
  error: "Only the workspace's owners and admins can get or release numbers.",
};
const VOBIZ_DOWN = {
  error:
    "Vobiz couldn't be reached or refused the request. Try again in a minute.",
};
const NOT_VERIFIED = {
  error: "Verify the workspace with Vobiz first, then pick a number.",
};
const TAKEN = { error: "That number was just taken. Pick another." };

/** What the deployment still needs before numbers can be rented, in words; undefined when nothing. */
export function numbersProblem() {
  const missing = [
    !vobizParent() && "VOBIZ_PARENT_AUTH_ID and VOBIZ_PARENT_AUTH_TOKEN",
    !numberMonthlyPaise() && "NUMBER_MONTHLY_PRICE_PAISE",
    !callPricePaisePerMinute() && "CALL_PRICE_PAISE_PER_MINUTE", // a number from us can't take calls without it
  ].filter(Boolean);
  return (
    telephonyProblem() ??
    (missing.length
      ? `Getting a number isn't set up yet. Add ${missing.join(" and ")} to the repo's .env, then restart the dashboard.`
      : undefined)
  );
}

async function lineOf(organizationId: string) {
  const [account] = await withOrg(organizationId, (tx) =>
    tx
      .select({
        id: telephonyAccounts.id,
        authId: telephonyAccounts.authId,
        managed: telephonyAccounts.managed,
        kycStatus: telephonyAccounts.kycStatus,
        kycSessionId: telephonyAccounts.kycSessionId,
        vobizAppId: telephonyAccounts.vobizAppId,
      })
      .from(telephonyAccounts)
      .where(eq(telephonyAccounts.provider, "vobiz")),
  );
  return account;
}

/** The sub-account's Application (one per workspace, its answer and hangup URLs ours), created once. */
async function applicationOf(
  organizationId: string,
  account: { id: string; authId: string; vobizAppId: string | null },
) {
  if (account.vobizAppId) return account.vobizAppId;
  const urls = vobizUrls();
  const appId =
    urls &&
    (await createApplication(account.authId, `ws-${organizationId}`, urls));
  if (appId)
    await withOrg(organizationId, (tx) =>
      tx
        .update(telephonyAccounts)
        .set({ vobizAppId: appId, updatedAt: new Date() })
        .where(eq(telephonyAccounts.id, account.id)),
    );
  return appId;
}

/**
 * "Get a number": creates the workspace's Vobiz sub-account (once; its token sealed at once) and Application, then
 * starts a KYC session, whose Vobiz page the browser goes to. Again ("Continue KYC") starts a new session.
 */
export async function startNumberSetup(
  scope: OrgScope,
): Promise<{ error?: string; redirect?: string }> {
  if (!canManage(scope)) return MANAGERS_ONLY;
  const problem = numbersProblem();
  if (problem) return { error: problem };
  const limited = await overLimit("telephony.number", scope.userId);
  if (limited) return { error: limited };
  const org = scope.organizationId;

  let account = await lineOf(org);
  if (account && !account.managed)
    return {
      error:
        "This workspace uses its own Vobiz account. Disconnect it first to get a number from us.",
    };
  if (account?.kycStatus === "completed")
    return { error: "The workspace is already verified." };
  if (!account) {
    const [who] = await withOrg(org, (tx) =>
      tx
        .select({ name: organizations.name, email: users.email })
        .from(organizations)
        .innerJoin(users, eq(users.id, scope.userId))
        .where(eq(organizations.id, org)),
    );
    const sub = who && (await createSubAccount(who.name, who.email));
    if (!sub) return VOBIZ_DOWN;
    const created = await withOrg(org, async (tx) => {
      const [row] = await tx
        .insert(telephonyAccounts)
        .values({
          organizationId: org,
          provider: "vobiz",
          authId: sub.authId,
          managed: true,
          connectedBy: scope.userId,
        })
        .onConflictDoNothing()
        .returning();
      if (!row) return undefined; // another click set it up meanwhile
      await tx.insert(telephonyCredentials).values({
        accountId: row.id,
        organizationId: org,
        secret: sealSecret(sub.token, row.id),
      });
      await audit(
        tx,
        scope,
        "telephony.connected",
        row.id,
        { provider: "vobiz", managed: true }, // never the token
        "workspace",
      );
      return row;
    });
    if (!created)
      return {
        error: "The phone line is being set up already. Reload the page.",
      };
    account = created;
  }

  if (!(await applicationOf(org, account))) return VOBIZ_DOWN;
  const session = await startKycSession(
    account.authId,
    `${publicBaseUrl()}${KYC_RETURN_PATH}`,
    callbackUrl(KYC_WEBHOOK_PATH, "kyc", org, account.id),
  );
  if (!session) return VOBIZ_DOWN;
  await withOrg(org, (tx) =>
    tx
      .update(telephonyAccounts)
      .set({
        kycSessionId: session.sessionId,
        kycStatus: "pending",
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(telephonyAccounts.id, account.id),
          ne(telephonyAccounts.kycStatus, "completed"),
        ),
      ),
  );
  return { redirect: session.widgetUrl };
}

/**
 * Brings the workspace's KYC status in line with Vobiz: never from a query string or webhook body, only from the
 * parent's own read of the KYC status of the sub-account stored for the workspace. Any session of that sub-account
 * counts: verified once its calls are unblocked. A hint (the signed webhook's account) that isn't the workspace's
 * changes nothing. Verified stays verified.
 */
export async function confirmKyc(
  organizationId: string,
  hint: { accountId?: string } = {},
) {
  const account = await lineOf(organizationId);
  if (!account?.managed || !account.kycSessionId) return undefined;
  if (
    (hint.accountId && hint.accountId !== account.id) ||
    account.kycStatus === "completed"
  )
    return account.kycStatus;
  const sessionId = account.kycSessionId;
  const vobiz = await getKycStatus(account.authId);
  if (!vobiz) return account.kycStatus;
  if (vobiz.subAccountId && vobiz.subAccountId !== account.authId) {
    console.warn(
      `Vobiz KYC status was for another account (${vobiz.subAccountId.slice(0, 3)}…); ignored.`,
    );
    return account.kycStatus;
  }
  const status: KycStatus =
    vobiz.status === "verified" ? "completed" : vobiz.status;
  if (status === account.kycStatus) return status;
  await withOrg(organizationId, async (tx) => {
    const [changed] = await tx
      .update(telephonyAccounts)
      .set({ kycStatus: status, updatedAt: new Date() })
      .where(
        and(
          eq(telephonyAccounts.id, account.id),
          eq(telephonyAccounts.kycSessionId, sessionId), // not a newer session started meanwhile
          ne(telephonyAccounts.kycStatus, "completed"),
        ),
      )
      .returning({ id: telephonyAccounts.id });
    if (changed)
      await systemAudit(
        tx,
        organizationId,
        `telephony.kyc_${status}`,
        account.id,
        {},
      );
  });
  return status;
}

const MAX_WEBHOOK = 64 * 1024;
const KycEvent = z.object({ session_id: z.string().min(1).max(128) });

/**
 * Vobiz's KYC events for a sub-account: signed with the parent's token over the raw body, and sent to the address
 * we signed for the workspace and account. Either failing gets 403 and changes nothing; then confirmKyc decides.
 */
export async function kycWebhook(request: Request) {
  const body = await readLimited(request, MAX_WEBHOOK);
  if (body === undefined) return new Response(null, { status: 413 });
  if (!kycWebhookSigned(body, request.headers.get("x-vobiz-signature")))
    return new Response(null, { status: 403 });
  const target = callbackOf(new URL(request.url).searchParams, "kyc");
  if (!target) return new Response(null, { status: 403 });
  try {
    KycEvent.parse(JSON.parse(body)); // a Vobiz KYC event; its session is no longer needed
  } catch {
    return new Response(null, { status: 400 });
  }
  // Any of the sub-account's sessions (an earlier one may be the one that finished) re-checks its status.
  await confirmKyc(target.org, { accountId: target.call });
  return Response.json({ status: "received" });
}

/**
 * Phone numbers (/numbers) re-checks a workspace still pending with Vobiz (one status read, rate-limited per person
 * like the KYC return), so one whose verification finished without our callback landing heals on its own.
 */
export async function refreshKyc(scope: OrgScope) {
  const account = await lineOf(scope.organizationId);
  if (
    account?.managed &&
    account.kycStatus === "pending" &&
    account.kycSessionId &&
    !(await overLimit("telephony.kyc", scope.userId))
  )
    await confirmKyc(scope.organizationId);
}

/**
 * One page of the numbers in stock whose digits contain `search` (empty: all): the parent's own numbers on Vobiz,
 * less any a workspace here holds. A page may come back empty while `more` still says another follows.
 */
export async function findNumbers(
  scope: OrgScope,
  search: unknown,
  page: unknown = 1,
): Promise<{ error: string } | { numbers: { e164: string }[]; more: boolean }> {
  if (!canManage(scope)) return MANAGERS_ONLY;
  const problem = numbersProblem();
  if (problem) return { error: problem };
  const digits = String(search ?? "")
    .replace(/\D/g, "")
    .slice(0, 15);
  const n = Number(page);
  const pageNo = Number.isSafeInteger(n) && n >= 1 && n <= 1000 ? n : 1;
  const account = await lineOf(scope.organizationId);
  if (!account?.managed || account.kycStatus !== "completed")
    return NOT_VERIFIED;
  const limited = await overLimit("telephony.search", scope.userId);
  if (limited) return { error: limited };
  const found = await stockNumbers(digits, pageNo);
  if (!found) return VOBIZ_DOWN;
  const held = await heldHere(found.numbers);
  return {
    numbers: found.numbers
      .filter((e164) => !held.has(e164))
      .map((e164) => ({ e164 })),
    more: found.more,
  };
}

/**
 * Whether Vobiz has the number assigned to the sub-account after an assign it didn't clearly answer, from the
 * parent's list. Right after the call only "ours" counts (the list may lag or not show sub-account numbers: refunding
 * one Vobiz did assign would strand it outside stock). When settling later, still on the parent means it wasn't
 * assigned. Anything else is "unknown".
 */
async function assignmentOf(
  number: string,
  subAuthId: string,
  settling = false,
) {
  const owner = await numberOwner(number);
  if (owner === subAuthId) return "assigned" as const;
  return settling && owner === vobizParent()?.authId
    ? ("refused" as const)
    : ("unknown" as const);
}

/**
 * Rents a number from stock: checked against Vobiz's stock again now (never the page's list), a pending row first (the
 * global unique index lets one workspace, and one click, have it), the first month from credits (once per row), then
 * Vobiz assigns it to the sub-account. Not assigned: refunded and back in stock. Assigned: the workspace's, wired now
 * or by "Retry setup".
 */
export async function buyNumber(
  scope: OrgScope,
  raw: unknown,
  shownPaise: unknown, // the monthly price the person saw: a ceiling only, never the price
): Promise<{ error?: string }> {
  if (!canManage(scope)) return MANAGERS_ONLY;
  const problem = numbersProblem();
  if (problem) return { error: problem };
  const e164 = toE164(typeof raw === "string" ? raw : undefined);
  const ceiling = Number(shownPaise);
  if (!e164 || !Number.isSafeInteger(ceiling) || ceiling < 0)
    return { error: "Pick a number from the list." };
  const price = numberMonthlyPaise()!;
  if (price > ceiling)
    return {
      error: `The price changed to ${formatPaise(price)} a month. Check it and pick again.`,
    };
  const org = scope.organizationId;
  const account = await lineOf(org);
  if (!account?.managed || account.kycStatus !== "completed")
    return NOT_VERIFIED;
  const limited = await overLimit("telephony.number", scope.userId);
  if (limited) return { error: limited };

  const stock = await stockNumbers(e164.slice(1));
  if (!stock) return VOBIZ_DOWN;
  if (!stock.numbers.includes(e164)) return TAKEN;

  const [row] = await withOrg(org, (tx) =>
    tx
      .insert(phoneNumbers)
      .values({
        organizationId: org,
        accountId: account.id,
        number: e164,
        managed: true,
        status: "pending",
        monthlyPaise: price,
      })
      .onConflictDoNothing()
      .returning({ id: phoneNumbers.id }),
  );
  if (!row) return TAKEN;
  const spent = await spendCredits({
    organizationId: org,
    paise: price,
    kind: "number_purchase",
    key: `number_purchase:${row.id}`,
    reference: row.id,
    createdBy: scope.userId,
    description: `Phone number ${e164}: first month`,
  });
  if (!spent.ok) {
    await withOrg(org, (tx) =>
      tx.delete(phoneNumbers).where(eq(phoneNumbers.id, row.id)),
    );
    return {
      error: `Not enough credits: ${e164} costs ${formatPaise(price)} a month, the first month now. Add credits, then try again.`,
    };
  }

  const confirming = {
    error: `We're confirming ${e164} with Vobiz. Within a few days it's either set up here or your credits are refunded.`,
  };
  let assigned = await assignToSubAccount(e164, account.authId);
  if (assigned === "unknown")
    assigned = await assignmentOf(e164, account.authId);
  // Vobiz may have assigned it: the row stays pending and the daily job settles it (set up, or refunded).
  if (assigned === "unknown") return confirming;
  if (assigned === "refused") {
    await freePending(org, row.id, e164);
    return {
      error: `Vobiz couldn't give you ${e164}, so your credits were refunded. Pick another number or try again.`,
    };
  }
  const marked = await withOrg(org, async (tx) => {
    const [mark] = await markAssigned(tx, row.id);
    if (mark)
      await audit(
        tx,
        scope,
        "telephony.number_bought",
        row.id,
        { number: e164, paise: price },
        "workspace",
      );
    return Boolean(mark);
  });
  if (!marked) return confirming; // no longer pending: the daily job settled it meanwhile
  return wire(org, account, {
    id: row.id,
    number: e164,
    assignedAt: new Date(),
  });
}

/**
 * Gives the number to the sub-account if that isn't recorded yet (a repeat may be refused, so it's recorded) and
 * points it at the Application; safe to repeat.
 */
async function wire(
  org: string,
  account: { id: string; authId: string; vobizAppId: string | null },
  number: { id: string; number: string; assignedAt: Date | null },
): Promise<{ error?: string }> {
  const failed = {
    error: `${number.number} is yours, but Vobiz couldn't finish connecting it. Use Retry setup in a minute.`,
  };
  const appId = await applicationOf(org, account);
  if (!appId) return failed;
  if (!number.assignedAt) {
    if (
      (await assignToSubAccount(number.number, account.authId)) !== "assigned"
    )
      return failed;
    await withOrg(org, (tx) =>
      tx
        .update(phoneNumbers)
        .set({ assignedAt: new Date() })
        .where(eq(phoneNumbers.id, number.id)),
    );
  }
  if (!(await attachApplication(number.number, appId))) return failed;
  await withOrg(org, (tx) =>
    tx
      .update(phoneNumbers)
      .set({ status: "active" })
      .where(
        and(
          eq(phoneNumbers.id, number.id),
          eq(phoneNumbers.status, "setup_failed"),
        ),
      ),
  );
  return {};
}

/** "Retry setup" for a number assigned to the workspace but not connected yet. */
export async function retryNumberSetup(
  scope: OrgScope,
  id: string,
): Promise<{ error?: string }> {
  if (!canManage(scope)) return MANAGERS_ONLY;
  const limited = await overLimit("telephony.number", scope.userId);
  if (limited) return { error: limited };
  const org = scope.organizationId;
  const account = await lineOf(org);
  const [number] = await withOrg(org, (tx) =>
    tx
      .select({
        id: phoneNumbers.id,
        number: phoneNumbers.number,
        assignedAt: phoneNumbers.assignedAt,
        provider: phoneNumbers.provider,
        didId: phoneNumbers.voicelinkDidId,
        stock: phoneNumbers.voicelinkStock,
      })
      .from(phoneNumbers)
      .where(
        and(
          eq(phoneNumbers.id, id),
          eq(phoneNumbers.managed, true),
          eq(phoneNumbers.status, "setup_failed"),
        ),
      ),
  );
  if (number?.provider === "voicelink") return retryVoicelinkSetup(org, number);
  if (!account?.managed || !number)
    return { error: "This number doesn't need setting up." };
  return wire(org, account, number);
}

/**
 * Takes a given-back number off the sub-account; once Vobiz agrees, the row goes and the number is back in stock.
 * During Vobiz's 15-day cool-off after its last call (or while Vobiz can't be reached) it stays `releasing`, never
 * answered and never offered to anyone, and the daily job asks again. A number never assigned has nothing to undo.
 */
async function unlinkAtVobiz(
  org: string,
  id: string,
  number: string,
  assigned: boolean,
  provider: TelephonyProvider = "vobiz",
) {
  if (provider === "voicelink") {
    // A number from our own stock is never released: it goes back on our shelf.
    if ((await freeStockNumber(org, id)) !== "bought") {
      await lowerVoicelinkChannels(org);
      return true;
    }
    // A VoiceLink number goes back to VoiceLink (release); until it agrees the row stays releasing and is asked again.
    if (!(await releaseDid(number))) return false;
  } else if (assigned) {
    const account = await lineOf(org);
    if (!account || !(await unassignFromSubAccount(number, account.authId)))
      return false;
  }
  await withOrg(org, (tx) =>
    tx
      .delete(phoneNumbers)
      .where(
        and(eq(phoneNumbers.id, id), eq(phoneNumbers.status, "releasing")),
      ),
  );
  if (provider === "voicelink") await lowerVoicelinkChannels(org);
  return true;
}

/** The workspace gives a number back: it's off its agent and stops taking calls at once; the month isn't refunded. */
export async function releaseManagedNumber(
  scope: OrgScope,
  id: string,
): Promise<{ error?: string }> {
  if (!canManage(scope)) return MANAGERS_ONLY;
  const limited = await overLimit("telephony.number", scope.userId);
  if (limited) return { error: limited };
  const org = scope.organizationId;
  const [row] = await withOrg(org, async (tx) => {
    const rows = await tx
      .update(phoneNumbers)
      .set({ status: "releasing", agentId: null })
      .where(
        and(
          eq(phoneNumbers.id, id),
          eq(phoneNumbers.managed, true),
          inArray(phoneNumbers.status, ["active", "setup_failed", "releasing"]),
        ),
      )
      .returning({
        number: phoneNumbers.number,
        assignedAt: phoneNumbers.assignedAt,
        provider: phoneNumbers.provider,
      });
    if (rows[0])
      await audit(
        tx,
        scope,
        "telephony.number_released",
        id,
        { number: rows[0].number, reason: "released_by_workspace" },
        "workspace",
      );
    return rows;
  });
  if (!row) return { error: "This number isn't one you can give back." };
  await unlinkAtVobiz(
    org,
    id,
    row.number,
    row.assignedAt !== null,
    row.provider,
  );
  return {};
}

type Renewal =
  "renewed" | "released" | "release_pending" | "settled" | "skipped";

const PENDING_MS = 30 * 60 * 1000; // an assignment answers in seconds; older pending rows were left by a crash or timeout
const GIVE_UP_MS = 3 * 86_400_000; // a rental Vobiz still can't confirm after 3 days is refunded
const STUCK_MS = 30 * 86_400_000; // a give-back Vobiz still refuses after 30 days is flagged to the admin

/**
 * A rental left pending: if Vobiz has the number on the workspace's sub-account, it's set up (it was paid for); if
 * it's still on the parent, what was spent on it is refunded (once) and the number is back in stock. While Vobiz can't
 * say, it waits, for at most 3 days: then it's refunded and the admin is told to check Vobiz's portal.
 */
async function settlePending(
  org: string,
  id: string,
  number: string,
  overdue: boolean,
): Promise<Renewal> {
  const account = await lineOf(org);
  if (!account?.managed) return "skipped";
  const state = await assignmentOf(number, account.authId, true);
  if (state === "unknown" && !overdue) return "skipped";
  if (state !== "assigned") {
    await freePending(org, id, number);
    if (state === "refused")
      console.warn(
        `Refunded the rental of ${masked(number)} (workspace ${org}): Vobiz didn't answer the assignment and the number is still on the parent account.`,
      );
    else
      console.error(
        `Refunded the rental of ${masked(number)} (workspace ${org}) after 3 days without Vobiz confirming the assignment. Check the number in the Vobiz portal: if it's assigned to the workspace's sub-account (${account.authId}), unassign it so it's back in stock.`,
      );
    return "settled";
  }
  const marked = await withOrg(org, async (tx) => {
    const [row] = await markAssigned(tx, id);
    if (row)
      await systemAudit(tx, org, "telephony.number_bought", id, {
        number,
        settledLater: true,
      });
    return Boolean(row);
  });
  if (marked) await wire(org, account, { id, number, assignedAt: new Date() });
  return "settled";
}

async function renewOne(org: string, id: string, now: Date): Promise<Renewal> {
  const step = await withOrg(org, async (tx) => {
    const [n] = await tx
      .select({
        number: phoneNumbers.number,
        status: phoneNumbers.status,
        monthlyPaise: phoneNumbers.monthlyPaise,
        paidThrough: phoneNumbers.paidThrough,
        createdAt: phoneNumbers.createdAt,
        assignedAt: phoneNumbers.assignedAt,
        provider: phoneNumbers.provider,
      })
      .from(phoneNumbers)
      .where(and(eq(phoneNumbers.id, id), eq(phoneNumbers.managed, true)))
      .for("update");
    if (!n) return "skipped" as const;
    const release = {
      act: "release" as const,
      number: n.number,
      assigned: n.assignedAt !== null,
      provider: n.provider,
    };
    if (n.status === "releasing") return release;
    if (n.status === "pending")
      return n.createdAt.getTime() <= now.getTime() - PENDING_MS
        ? {
            act: "settle" as const,
            number: n.number,
            provider: n.provider,
            overdue: n.createdAt.getTime() <= now.getTime() - GIVE_UP_MS,
          }
        : ("skipped" as const);
    if (
      (n.status !== "active" && n.status !== "setup_failed") ||
      !n.paidThrough ||
      n.paidThrough > now
    )
      return "skipped" as const;
    const paise = n.monthlyPaise ?? 0;
    // A VoiceLink number always has a price: a missing one is never free rent, it counts as unpaid.
    if (n.provider === "voicelink" && paise <= 0)
      console.error(
        `Number ${n.number.slice(-4)} (workspace ${org}) has no rent set: treated as unpaid.`,
      );
    const spent =
      n.provider === "voicelink" && paise <= 0
        ? { ok: false as const }
        : paise > 0
          ? await spendCredits(
              {
                organizationId: org,
                paise,
                kind: "number_renewal",
                key: `number_renewal:${id}:${n.paidThrough.toISOString()}`, // once per period
                reference: id,
                description: `Phone number ${n.number}: a month's rent`,
              },
              tx,
            )
          : { ok: true as const };
    if (spent.ok) {
      await tx
        .update(phoneNumbers)
        .set({
          paidThrough: sql`${phoneNumbers.paidThrough} + interval '1 month'`,
        })
        .where(eq(phoneNumbers.id, id));
      return "renewed" as const;
    }
    // No grace: unpaid on the renewal date, it stops answering now and goes back to stock once Vobiz lets it.
    await tx
      .update(phoneNumbers)
      .set({ status: "releasing", agentId: null })
      .where(eq(phoneNumbers.id, id));
    await systemAudit(tx, org, "telephony.number_released", id, {
      number: n.number,
      reason: "insufficient_credits",
    });
    return release;
  });
  if (typeof step === "string") return step;
  if (step.act === "settle")
    return step.provider === "voicelink"
      ? settleVoicelinkPending(org, id, step.number, step.overdue)
      : settlePending(org, id, step.number, step.overdue);
  if (await unlinkAtVobiz(org, id, step.number, step.assigned, step.provider))
    return "released";
  // The cool-off restarts with each call to the number, so a give-back can wait long: flag it once it's 30 days old.
  const [given] = await withOrg(org, (tx) =>
    tx
      .select({ at: auditLogs.createdAt })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.targetId, id),
          eq(auditLogs.action, "telephony.number_released"),
        ),
      )
      .orderBy(desc(auditLogs.createdAt))
      .limit(1),
  );
  if (given && given.at.getTime() <= now.getTime() - STUCK_MS)
    console.warn(
      `Phone number ${masked(step.number)} (workspace ${org}) was given back over 30 days ago and Vobiz still won't take it off the sub-account (its 15-day cool-off restarts with each call). Check it in the Vobiz portal.`,
    );
  return "release_pending";
}

/**
 * The daily job (scripts/renew-numbers.mts): charges each managed number whose rent is due a month's rent, once per
 * period, or takes it from the workspace; asks Vobiz again to take back numbers given back (the 15-day cool-off);
 * settles rentals left pending; and
 * closes (and charges) managed calls whose hang-up never reached us. Numbers more than one period
 * behind (the job didn't run) are caught up, one period at a time.
 */
export async function renewDueNumbers(now = new Date()) {
  const summary: Record<Renewal, number> = {
    renewed: 0,
    released: 0,
    release_pending: 0,
    settled: 0,
    skipped: 0,
  };
  const settled = new Set<string>();
  for (let pass = 0; pass < 24; pass++) {
    const due = await db.execute<{
      organization_id: string;
      phone_number_id: string;
    }>(sql`select * from due_managed_numbers(${now.toISOString()})`);
    let renewed = false;
    for (const row of due.rows) {
      if (settled.has(row.phone_number_id)) continue;
      const outcome = await renewOne(
        row.organization_id,
        row.phone_number_id,
        now,
      );
      summary[outcome]++;
      if (outcome === "renewed") renewed = true;
      else settled.add(row.phone_number_id);
    }
    if (!renewed) break;
  }
  const stale = await db.execute<{ organization_id: string; call_id: string }>(
    sql`select * from stale_managed_calls(${now.toISOString()})`,
  );
  let callsClosed = 0;
  for (const call of stale.rows)
    if (await closeStaleCall(call.organization_id, call.call_id, now))
      callsClosed++;
  return { ...summary, calls_closed: callsClosed };
}

/** True when due_managed_numbers and stale_managed_calls see every workspace: their owner bypasses row-level security. */
export async function renewalsReady() {
  const result = await db.execute<{ ready: boolean }>(sql`
    select r.rolsuper or r.rolbypassrls as ready
    from pg_proc p join pg_roles r on r.oid = p.proowner
    where p.proname in ('due_managed_numbers', 'stale_managed_calls')`);
  return result.rows.length === 2 && result.rows.every((r) => r.ready === true);
}

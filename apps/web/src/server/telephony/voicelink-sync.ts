import { and, asc, eq, inArray, lt, notInArray, or } from "drizzle-orm";

import { db } from "@/db";
import { organizations, phoneNumbers, voicelinkFreedDids } from "@/db/schema";
import { voicelinkReseller } from "@/env";
import { overLimit } from "@/server/rate-limit";
import { masked, systemAudit } from "@/server/telephony/rental";
import {
  clientNumbers,
  ensureRouting,
  getProfile,
  setClientChannels,
} from "@/server/telephony/voicelink";
import { workspaceUrls } from "@/server/telephony/voicelink-calls";
import {
  nameParts,
  serially,
  voicelinkAccount,
} from "@/server/telephony/voicelink-numbers";
import { type OrgScope, withOrg } from "@/server/tenancy";
import { canManage } from "@/server/workspace";

// Numbers assigned to a workspace's VoiceLink client by the platform (in VoiceLink's panel). Such a row is provider
// voicelink with managed false: no rent, and never released, mapped or reassigned by us. Its status says what it
// still needs: pending (a call channel), setup_failed (call routing), active.

type Account = { id: string; clientId: string };
type Read = NonNullable<Awaited<ReturnType<typeof clientNumbers>>>;

const UNREAD = {
  error:
    "VoiceLink's numbers couldn't be read just now, so nothing changed. Try again in a minute.",
};

/**
 * Brings the workspace's numbers in line with what VoiceLink says is on its client (page visits and Refresh).
 * `reroute` (the Refresh button) also re-sends active numbers' bot address, which changes with the voice tunnel.
 */
export async function syncVoicelinkNumbers(
  scope: OrgScope,
  reroute = false,
): Promise<{ error?: string }> {
  if (!canManage(scope))
    return {
      error: "Only the workspace's owners and admins can refresh numbers.",
    };
  if (!voicelinkReseller()) return {};
  const org = scope.organizationId;
  const account = await voicelinkAccount(org);
  if (!account) return {};
  const limited = await overLimit("telephony.sync", scope.userId);
  if (limited) return { error: limited };
  // shortcut: in-process only; two processes syncing at once are held apart by the unique number index.
  return serially(`sync:${org}`, () => sync(org, account, reroute));
}

async function sync(org: string, account: Account, reroute: boolean) {
  const startedAt = new Date();
  const read = await clientNumbers(account.clientId);
  if (!read) return UNREAD;
  const present = [...read.assigned.keys(), ...read.unproven];

  const { removed, held } = await withOrg(org, async (tx) => {
    const removed = await tx
      .delete(phoneNumbers)
      .where(
        and(
          eq(phoneNumbers.accountId, account.id),
          eq(phoneNumbers.provider, "voicelink"),
          eq(phoneNumbers.managed, false), // app-bought and stock numbers are never removed here
          notInArray(phoneNumbers.number, present),
        ),
      )
      .returning({
        id: phoneNumbers.id,
        number: phoneNumbers.number,
        status: phoneNumbers.status,
      });
    for (const r of removed)
      await systemAudit(tx, org, "telephony.number_removed", r.id, {
        number: r.number,
        reason: "unassigned_on_voicelink",
      });
    const held = await tx
      .select({ number: phoneNumbers.number })
      .from(phoneNumbers);
    return { removed, held: new Set(held.map((h) => h.number)) };
  });

  // A given-back stock number stays mapped to its old client. Once it's seen off that client, it's no leftover any
  // more, so a later assignment by hand counts. (Freed during this read: left alone.)
  await db
    .delete(voicelinkFreedDids)
    .where(
      and(
        eq(voicelinkFreedDids.clientId, account.clientId),
        lt(voicelinkFreedDids.freedAt, startedAt),
        notInArray(voicelinkFreedDids.number, present),
      ),
    );

  let added = 0;
  const skipped: string[] = [];
  for (const [number, didId] of read.assigned) {
    if (held.has(number)) continue;
    const why = didId
      ? await add(org, account, number, didId)
      : "not in the purchased list";
    if (why) skipped.push(`${masked(number)} ${why}`);
    else added++;
  }

  const waiting = await connect(org, account, read, removed, reroute);
  console.info(
    `VoiceLink numbers (workspace ${org}): VoiceLink reports ${read.assigned.size} for the client; ${added} added, ${removed.length} removed, ${waiting} waiting for a channel or setup; skipped: ${skipped.join(", ") || "none"}.`,
  );
  return {};
}

/** Adds one assigned number; returns why not, when it isn't added. */
function add(org: string, account: Account, number: string, didId: string) {
  return withOrg(org, async (tx) => {
    const [row] = await tx
      .insert(phoneNumbers)
      .values({
        organizationId: org,
        accountId: account.id,
        number,
        provider: "voicelink",
        voicelinkDidId: didId,
        managed: false,
        status: "pending",
      })
      .onConflictDoNothing()
      .returning({ id: phoneNumbers.id });
    if (!row) return "held by another workspace";
    // Checked after the insert, which waits for a give-back still committing.
    const same = or(
      eq(voicelinkFreedDids.didId, didId),
      eq(voicelinkFreedDids.number, number),
    );
    const freed = await tx.select().from(voicelinkFreedDids).where(same);
    // On the client it was given back from, it's still our stock, not an assignment: otherwise it would come
    // straight back for free.
    if (freed.some((f) => f.clientId === account.clientId)) {
      await tx.delete(phoneNumbers).where(eq(phoneNumbers.id, row.id));
      return "given back by this workspace and still mapped to it";
    }
    await tx.delete(voicelinkFreedDids).where(same); // moved by hand: no longer stock
    await systemAudit(tx, org, "telephony.number_assigned", row.id, { number });
    return undefined;
  });
}

const RANK = { active: 0, setup_failed: 1, pending: 2, releasing: 3 };

/**
 * Gives each assigned number a call channel (one per live number, from the pool only: never bought) and routes it to
 * the workspace's bot. Channels are never lowered below what the client's numbers need; those of removed numbers go
 * back. Returns how many numbers still can't take calls.
 */
async function connect(
  org: string,
  account: Account,
  read: Read,
  removed: { status: string }[],
  reroute: boolean,
) {
  const rows = await withOrg(org, (tx) =>
    tx
      .select({
        id: phoneNumbers.id,
        number: phoneNumbers.number,
        didId: phoneNumbers.voicelinkDidId,
        managed: phoneNumbers.managed,
        status: phoneNumbers.status,
      })
      .from(phoneNumbers)
      .where(
        and(
          eq(phoneNumbers.accountId, account.id),
          inArray(phoneNumbers.status, ["active", "setup_failed", "pending"]),
        ),
      )
      .orderBy(asc(phoneNumbers.createdAt)),
  );
  const assigned = rows
    .filter((r) => !r.managed)
    .sort((a, b) => RANK[a.status] - RANK[b.status]);
  const freed = removed.filter((r) => r.status !== "pending").length;
  if (!assigned.length && !freed) return 0;
  const others = rows.filter((r) => r.managed && r.status !== "pending").length;

  // How many of the assigned numbers have a channel; undefined when VoiceLink can't say (nothing is changed then).
  let room: number | undefined;
  const pool = await getProfile(true);
  if (pool?.unlimited) room = assigned.length;
  else if (pool && read.channels !== undefined) {
    let channels = read.channels;
    const need = others + assigned.length;
    const target =
      channels < need
        ? channels + Math.min(need - channels, pool.available)
        : Math.max(need, channels - freed);
    if (target !== channels) {
      const [who] = await withOrg(org, (tx) =>
        tx
          .select({ name: organizations.name })
          .from(organizations)
          .where(eq(organizations.id, org)),
      );
      if (
        await setClientChannels(account.clientId, target, nameParts(who?.name))
      )
        channels = target;
    }
    room = Math.max(0, channels - others);
  } else console.warn(`VoiceLink channels unknown for workspace ${org}.`);

  const urls = workspaceUrls(org);
  let waiting = 0;
  for (const [i, n] of assigned.entries()) {
    let status = n.status;
    if (room !== undefined && i >= room) status = "pending";
    else if (room !== undefined && (reroute || status !== "active"))
      status =
        urls &&
        (await ensureRouting({
          clientId: account.clientId,
          botName: `Voice agent (ws ${org.replace(/-/g, "").slice(0, 8)})`,
          didId: n.didId!,
          didNumber: n.number,
          wsUrl: urls.ws,
          webhookUrl: urls.webhook,
        }))
          ? "active"
          : "setup_failed";
    if (status !== "active") waiting++;
    if (status !== n.status)
      await withOrg(org, (tx) =>
        tx
          .update(phoneNumbers)
          .set({ status })
          .where(
            and(eq(phoneNumbers.id, n.id), eq(phoneNumbers.managed, false)),
          ),
      );
  }
  return waiting;
}

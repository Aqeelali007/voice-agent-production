import { eq } from "drizzle-orm";

import { db } from "@/db";
import {
  phoneNumbers,
  telephonyAccounts,
  voicelinkFreedDids,
} from "@/db/schema";
import { voicelinkStockPricePaise } from "@/env";
import { heldHere, masked } from "@/server/telephony/rental";
import {
  availableDids,
  type Did,
  disableRouting,
  ownedDids,
  type ResellerDid,
} from "@/server/telephony/voicelink";
import { withOrg } from "@/server/tenancy";

// Our own VoiceLink stock: numbers already on the reseller account. Only two kinds count: those on no client, and
// those the app sold from stock and got back (voicelink_freed_dids). Any other mapped number may be one the founder
// gave a business by hand in VoiceLink's panel, and is never offered.

export type StockDid = {
  did: Did;
  typeId?: string;
  holder?: string; // the old client it's still mapped to
};

const entry = (d: ResellerDid, paise: number, holder?: string): StockDid => ({
  did: {
    id: d.id,
    number: d.number,
    typeLabel: d.typeLabel,
    paise,
    inStock: true,
  },
  typeId: d.typeId,
  holder,
});

/** The stock no workspace holds, priced. `complete` is false when VoiceLink couldn't say, so absence proves nothing. */
export async function readStock() {
  const available = await availableDids();
  const freed = await db.select().from(voicelinkFreedDids);
  const owned = freed.length ? await ownedDids() : [];
  const found: StockDid[] = [];
  for (const f of freed) {
    const unmapped = available?.find((d) => d.id === f.didId);
    if (unmapped) {
      found.push(entry(unmapped, f.monthlyPaise));
      continue;
    }
    const row = owned?.find((d) => d.id === f.didId && d.number === f.number);
    // On another client than the one it was freed from: moved by hand, so it isn't ours to give.
    // shortcut: a reply naming no client can't show such a move; check this table before moving a freed number by hand.
    if (row && (!row.clientId || row.clientId === f.clientId))
      found.push(entry(row, f.monthlyPaise, f.clientId));
  }
  for (const d of available ?? []) {
    if (freed.some((f) => f.didId === d.id)) continue;
    const paise = d.paise ?? voicelinkStockPricePaise();
    if (paise && paise > 0) found.push(entry(d, paise));
    else
      console.warn(
        `VoiceLink stock number ${masked(d.number)} isn't offered: VoiceLink lists no rate and VOICELINK_STOCK_PRICE_PAISE isn't set.`,
      );
  }
  const held = await heldHere(found.map((s) => s.did.number));
  const list = found.filter((s) => !held.has(s.did.number));
  // Counts only: tells "VoiceLink lists none" apart from "we didn't show it".
  console.warn(
    `VoiceLink stock: ${available?.length ?? "unreadable"} unassigned number(s) on the reseller account, ${list.length} offered (types: ${list.map((s) => s.typeId ?? "unknown").join(",") || "none"}).`,
  );
  return { list, complete: available !== undefined && owned !== undefined };
}

/**
 * Where VoiceLink has a stock number we were giving `clientId`: "ours", "free" (on no client), "elsewhere", "unclear"
 * (both lists read, neither proves it) or undefined (couldn't say).
 */
export async function stockWhereabouts(didId: string, clientId: string) {
  const owned = await ownedDids();
  const on = owned?.find((d) => d.id === didId)?.clientId;
  if (on) return on === clientId ? ("ours" as const) : ("elsewhere" as const);
  const available = await availableDids();
  if (available?.some((d) => d.id === didId)) return "free" as const;
  return owned && available ? ("unclear" as const) : undefined;
}

/**
 * A given-back number from stock: routing off, then (in one step) off the workspace and remembered as free. "bought"
 * when the row isn't from stock (the caller releases it at VoiceLink); "gone" when another run already handled it.
 */
export async function freeStockNumber(org: string, id: string) {
  const [row] = await withOrg(org, (tx) =>
    tx
      .select({
        stock: phoneNumbers.voicelinkStock,
        didId: phoneNumbers.voicelinkDidId,
        clientId: telephonyAccounts.authId,
      })
      .from(phoneNumbers)
      .innerJoin(
        telephonyAccounts,
        eq(telephonyAccounts.id, phoneNumbers.accountId),
      )
      .where(eq(phoneNumbers.id, id)),
  );
  if (!row) return "gone" as const;
  if (!row.stock) return "bought" as const;
  const didId = row.didId!;
  await disableRouting(didId); // while the row still holds the number, so a next buyer's routing isn't switched off
  await withOrg(org, async (tx) => {
    const [gone] = await tx
      .delete(phoneNumbers)
      .where(eq(phoneNumbers.id, id))
      .returning({
        number: phoneNumbers.number,
        paise: phoneNumbers.monthlyPaise,
      });
    if (!gone) return;
    const freed = {
      number: gone.number,
      clientId: row.clientId,
      monthlyPaise: gone.paise!,
    };
    await tx
      .insert(voicelinkFreedDids)
      .values({ didId, ...freed })
      .onConflictDoUpdate({
        target: voicelinkFreedDids.didId,
        set: { ...freed, freedAt: new Date() },
      });
  });
  return "freed" as const;
}

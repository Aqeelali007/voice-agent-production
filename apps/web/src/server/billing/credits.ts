import { and, desc, eq, gte, sql } from "drizzle-orm";

import { creditBalances, creditEntries, type CreditKind } from "@/db/schema";
import { formatPaise } from "@/lib/credits";
import { type OrgScope, type Tx, withOrg } from "@/server/tenancy";

// The workspace's prepaid credits, in paise. Every change is one credit_entries row plus the same change to
// credit_balances, in one transaction. Each row has a key unique in its workspace, so a retried spend or a replayed
// payment lands on the row already there and changes nothing. A spend lowers the balance only where it covers the
// amount (one conditional update, which locks the balance row), so concurrent spends queue and can't overdraw.

export type CreditMovement = {
  organizationId: string;
  paise: number; // whole and positive; a spend is stored negative
  key: string; // e.g. "number_purchase:<phone number id>:<period>"
  reference?: string; // e.g. the phone number's id or the Razorpay payment id
  description?: string; // shown on the statement
  createdBy?: string | null;
};
export type SpendKind = Extract<
  CreditKind,
  "number_purchase" | "number_renewal" | "adjustment" | "call_minutes"
>;
export type AddKind = Extract<CreditKind, "topup" | "refund" | "adjustment">;

export type SpendResult =
  | { ok: true; duplicate: boolean } // duplicate: this key was spent before; nothing changed now
  | { ok: false; error: "insufficient" };

class Insufficient extends Error {}

function checked<T extends CreditMovement>(movement: T) {
  if (!Number.isSafeInteger(movement.paise) || movement.paise <= 0)
    throw new Error("A credit movement is a positive whole number of paise.");
  if (!movement.key) throw new Error("A credit movement needs its key.");
  return movement;
}

/** In the caller's transaction (already inside withOrg for this organization), or in a new one. */
const inOrg = <T>(
  organizationId: string,
  tx: Tx | undefined,
  work: (tx: Tx) => Promise<T>,
) => (tx ? work(tx) : withOrg(organizationId, work));

/** The workspace's balance in paise. */
export async function creditBalance(scope: OrgScope) {
  const [row] = await withOrg(scope.organizationId, (tx) =>
    tx.select({ paise: creditBalances.paise }).from(creditBalances),
  );
  return row?.paise ?? 0;
}

/**
 * Takes `paise` from the balance, once per key. Never overdraws: without enough credits it changes nothing and says
 * insufficient. With `tx`, runs inside it (a savepoint keeps a refused spend from touching the caller's other work).
 */
export function spendCredits(
  movement: CreditMovement & { kind: SpendKind },
  tx?: Tx,
): Promise<SpendResult> {
  const m = checked(movement);
  return inOrg(m.organizationId, tx, async (outer) => {
    try {
      return await outer.transaction(async (sp) => {
        const [entry] = await sp
          .insert(creditEntries)
          .values({ ...m, paise: -m.paise })
          .onConflictDoNothing({
            target: [creditEntries.organizationId, creditEntries.key],
          })
          .returning({ id: creditEntries.id });
        if (!entry) return { ok: true as const, duplicate: true };
        const [left] = await sp
          .update(creditBalances)
          .set({
            paise: sql`${creditBalances.paise} - ${m.paise}`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(creditBalances.organizationId, m.organizationId),
              gte(creditBalances.paise, m.paise),
            ),
          )
          .returning({ paise: creditBalances.paise });
        if (!left) throw new Insufficient(); // rolls the entry back to the savepoint
        return { ok: true as const, duplicate: false };
      });
    } catch (error) {
      if (error instanceof Insufficient)
        return { ok: false as const, error: "insufficient" as const };
      throw error;
    }
  });
}

/**
 * Takes up to `paise`, once per key: all of it when the balance covers it, else what's left (never below zero). For
 * what was already used, like a call's minutes. A shortfall is added to the entry's description. Returns what was
 * taken (on a repeat of the key, what was taken then).
 */
export function spendCreditsUpTo(
  movement: CreditMovement & { kind: SpendKind },
  tx?: Tx,
): Promise<{ spentPaise: number; duplicate: boolean }> {
  const m = checked(movement);
  return inOrg(m.organizationId, tx, async (t) => {
    const [done] = await t
      .select({ paise: creditEntries.paise })
      .from(creditEntries)
      .where(
        and(
          eq(creditEntries.organizationId, m.organizationId),
          eq(creditEntries.key, m.key),
        ),
      );
    if (done) return { spentPaise: -done.paise, duplicate: true };
    const [balance] = await t
      .select({ paise: creditBalances.paise })
      .from(creditBalances)
      .where(eq(creditBalances.organizationId, m.organizationId))
      .for("update"); // held until the spend below, so the amount can't be outrun
    const paise = Math.min(m.paise, balance?.paise ?? 0);
    if (paise <= 0) return { spentPaise: 0, duplicate: false };
    const short = m.paise - paise;
    const spent = await spendCredits(
      {
        ...m,
        paise,
        description: short
          ? `${m.description ?? ""} (${formatPaise(short)} not charged: not enough credits)`.trim()
          : m.description,
      },
      t,
    );
    return { spentPaise: spent.ok ? paise : 0, duplicate: false };
  });
}

/** Adds `paise` to the balance, once per key (a top-up, refund or adjustment). */
export function addCredits(
  movement: CreditMovement & { kind: AddKind },
  tx?: Tx,
): Promise<{ duplicate: boolean }> {
  const m = checked(movement);
  return inOrg(m.organizationId, tx, async (t) => {
    const [entry] = await t
      .insert(creditEntries)
      .values(m)
      .onConflictDoNothing({
        target: [creditEntries.organizationId, creditEntries.key],
      })
      .returning({ id: creditEntries.id });
    if (!entry) return { duplicate: true };
    await t
      .insert(creditBalances)
      .values({ organizationId: m.organizationId, paise: m.paise })
      .onConflictDoUpdate({
        target: creditBalances.organizationId,
        set: {
          paise: sql`${creditBalances.paise} + ${m.paise}`,
          updatedAt: new Date(),
        },
      });
    return { duplicate: false };
  });
}

/** Gives back credits, e.g. for a number that couldn't be bought after it was paid for. */
export const refundCredits = (movement: CreditMovement, tx?: Tx) =>
  addCredits({ ...movement, kind: "refund" }, tx);

const DAY_MS = 24 * 60 * 60 * 1000;
const spentSince = (since: Date) =>
  sql<number>`coalesce(-sum(${creditEntries.paise}) filter (where ${creditEntries.kind} in ('number_purchase','number_renewal','call_minutes','refund') and ${creditEntries.createdAt} >= ${since.toISOString()}), 0)::bigint`.mapWith(
    Number,
  );

/** The Billing page: balance, what was spent lately (net of refunds), the last top-up and the latest movements. */
export async function creditOverview(scope: OrgScope, limit = 100) {
  const now = Date.now();
  return withOrg(scope.organizationId, async (tx) => {
    const [[balance], [spent], [lastTopUp], entries] = await Promise.all([
      tx.select({ paise: creditBalances.paise }).from(creditBalances),
      tx
        .select({
          day: spentSince(new Date(now - DAY_MS)),
          month: spentSince(new Date(now - 30 * DAY_MS)),
        })
        .from(creditEntries),
      tx
        .select({ paise: creditEntries.paise, at: creditEntries.createdAt })
        .from(creditEntries)
        .where(eq(creditEntries.kind, "topup"))
        .orderBy(desc(creditEntries.createdAt))
        .limit(1),
      tx
        .select({
          id: creditEntries.id,
          kind: creditEntries.kind,
          paise: creditEntries.paise,
          description: creditEntries.description,
          at: creditEntries.createdAt,
        })
        .from(creditEntries)
        .orderBy(desc(creditEntries.createdAt), desc(creditEntries.id))
        .limit(limit),
    ]);
    return {
      balancePaise: balance?.paise ?? 0,
      spent24hPaise: spent?.day ?? 0,
      spent30dPaise: spent?.month ?? 0,
      lastTopUp: lastTopUp ?? null,
      entries,
    };
  });
}

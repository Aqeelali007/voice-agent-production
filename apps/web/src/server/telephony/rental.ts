import { and, eq, sql } from "drizzle-orm";

import { db } from "@/db";
import { auditLogs, creditEntries, phoneNumbers } from "@/db/schema";
import { refundCredits } from "@/server/billing/credits";
import { type Tx, withOrg } from "@/server/tenancy";

// What the Vobiz and VoiceLink rentals of platform-supplied numbers share: the audit entry for the system, the
// pending -> bought step, and the refund of a rental that didn't happen.

/** The renewal job and Vobiz's webhook act for nobody: their audit entries have no actor. */
export const systemAudit = (
  tx: Tx,
  organizationId: string,
  action: string,
  targetId: string,
  data: Record<string, unknown>,
) =>
  tx.insert(auditLogs).values({
    organizationId,
    actorId: null,
    action,
    targetType: "workspace",
    targetId,
    data,
  });

/** Those of `numbers` any workspace holds, in any state (route_phone_number sees past row-level security). */
export async function heldHere(numbers: string[]) {
  if (!numbers.length) return new Set<string>();
  const list = sql.join(
    numbers.map((n) => sql`${n}`),
    sql`, `,
  );
  const result = await db.execute<{ n: string }>(
    sql`select n from unnest(array[${list}]::text[]) as n where exists (select 1 from route_phone_number(n))`,
  );
  return new Set(result.rows.map((r) => r.n));
}

/** The last 4 digits, for logs: a number is never logged whole. */
export const masked = (number: string) => `…${number.slice(-4)}`;

/** Assigned: the workspace's from now, rented a month; "setup_failed" until it's wired, so a crash leaves "Retry setup". */
export const markAssigned = (tx: Tx, id: string) =>
  tx
    .update(phoneNumbers)
    .set({
      status: "setup_failed",
      assignedAt: new Date(),
      paidThrough: sql`now() + interval '1 month'`,
    })
    .where(and(eq(phoneNumbers.id, id), eq(phoneNumbers.status, "pending")))
    .returning({ id: phoneNumbers.id });

/** A pending rental that didn't happen: the row goes (the number is back in stock) and what was spent is refunded, once. */
export const freePending = (
  org: string,
  id: string,
  number: string,
  why = "Vobiz didn't assign it",
) =>
  withOrg(org, async (tx) => {
    const [gone] = await tx
      .delete(phoneNumbers)
      .where(and(eq(phoneNumbers.id, id), eq(phoneNumbers.status, "pending")))
      .returning({ id: phoneNumbers.id });
    const [spent] = gone
      ? await tx
          .select({ paise: creditEntries.paise })
          .from(creditEntries)
          .where(eq(creditEntries.key, `number_purchase:${id}`))
      : [];
    if (spent && spent.paise < 0)
      await refundCredits(
        {
          organizationId: org,
          paise: -spent.paise,
          key: `number_refund:${id}`,
          reference: id,
          description: `Phone number ${number}: refunded, ${why}`,
        },
        tx,
      );
  });

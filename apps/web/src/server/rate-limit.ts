import { and, eq, lt, sql } from "drizzle-orm";

import { db } from "@/db";
import { rateLimits } from "@/db/schema";
import type { Tx } from "@/server/tenancy";

// Per-user limits on what spends AI or voice credits or reaches outside systems, checked where the public
// endpoints (server actions and routes) start. Counted in Postgres, so they hold across dashboard processes.

const HOUR = 60 * 60 * 1000;

/** Uses per user per window. Generous for a person; they stop a script or a stuck button. */
export const LIMITS = {
  "builder.message": [60, HOUR], // each one is a model call
  "builder.generate": [20, HOUR],
  "test.call": [60, HOUR],
  "voice.preview": [120, HOUR],
  "integration.call": [60, HOUR],
  "document.upload": [60, HOUR],
  "workspace.export": [10, HOUR],
  "telephony.call": [20, HOUR], // a real phone call, paid on the workspace's Vobiz account
  "telephony.webhook": [600, HOUR], // VoiceLink call webhooks for one workspace (keyed by workspace, not user)
  "billing.order": [30, HOUR], // a Razorpay order for a top-up
  "telephony.number": [20, HOUR], // KYC, buying, setting up or releasing a platform-supplied number
  "telephony.search": [120, HOUR], // searching Vobiz's numbers for sale
  "telephony.sync": [60, HOUR], // reading the workspace's assigned numbers from VoiceLink (page visits and Refresh)
  "telephony.kyc": [60, HOUR], // coming back from Vobiz's KYC page: a status read with our parent account
} as const satisfies Record<string, readonly [uses: number, windowMs: number]>;

/**
 * Counts one use of `action` by the user. Returns what to tell them once this window's uses are spent,
 * or undefined while they're within it. In a transaction, the use counts only if that commits.
 */
export async function overLimit(
  action: keyof typeof LIMITS,
  userId: string,
  tx: Tx | typeof db = db,
): Promise<string | undefined> {
  const [uses, windowMs] = LIMITS[action];
  const windowStart = new Date(Math.floor(Date.now() / windowMs) * windowMs);
  const key = `${action}:${userId}`;
  const [row] = await tx
    .insert(rateLimits)
    .values({ key, windowStart, hits: 1 })
    .onConflictDoUpdate({
      target: [rateLimits.key, rateLimits.windowStart],
      set: { hits: sql`${rateLimits.hits} + 1` },
    })
    .returning({ hits: rateLimits.hits });
  if (row!.hits === 1)
    // A new window: this key's earlier ones are done with.
    await tx
      .delete(rateLimits)
      .where(
        and(eq(rateLimits.key, key), lt(rateLimits.windowStart, windowStart)),
      );
  if (row!.hits <= uses) return undefined;
  const minutes = Math.ceil(
    (windowStart.getTime() + windowMs - Date.now()) / 60_000,
  );
  return `You've done that many times in a short while. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`;
}

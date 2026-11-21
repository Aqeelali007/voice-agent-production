import { sql } from "drizzle-orm";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";

import { db } from "@/db";
import { auth } from "@/server/auth";
import { roleIn, startingOrganization } from "@/server/organizations";

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type OrgScope = { userId: string; organizationId: string; role: string };

/**
 * The signed-in user and the organization they're working in, from the server-side session.
 * Every page and server action that touches tenant data starts here; ids from the client are never
 * trusted. Signed-out requests go to the sign-in page.
 */
export const requireOrg = cache(async (): Promise<OrgScope> => {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");
  const userId = session.user.id;

  const active = session.session.activeOrganizationId;
  const role = active ? await roleIn(active, userId) : undefined;
  if (active && role) return { userId, organizationId: active, role };
  // No active organization, or the user was removed from it: use their first one.
  return { userId, ...(await startingOrganization(userId)) };
}); // cache(): one session read per page render, and the same scope object, so the caches above hit

/** Runs `work` in a transaction where row-level security shows only this organization's rows. */
export function withOrg<T>(
  organizationId: string,
  work: (tx: Tx) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select set_config('app.org_id', ${organizationId}, true)`,
    );
    return work(tx);
  });
}

import { rm } from "node:fs/promises";
import path from "node:path";

import { and, asc, eq, sql } from "drizzle-orm";

import { db } from "@/db";
import { members, organizations, users } from "@/db/schema";
import { DATA_DIR } from "@/env";

export type Membership = { organizationId: string; role: string };

/**
 * The organization a new session starts in: the user's oldest membership, or, on their first
 * sign-in, a new personal workspace with them as owner. Individuals and teams share one model.
 */
export async function startingOrganization(
  userId: string,
): Promise<Membership> {
  return db.transaction(async (tx) => {
    // Two first sign-ins at the same moment must create one workspace, not two.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${userId}))`);
    const [existing] = await tx
      .select({ organizationId: members.organizationId, role: members.role })
      .from(members)
      .where(eq(members.userId, userId))
      .orderBy(asc(members.createdAt))
      .limit(1);
    if (existing) return existing;

    const [user] = await tx
      .select({ name: users.name })
      .from(users)
      .where(eq(users.id, userId));
    const now = new Date();
    const [org] = await tx
      .insert(organizations)
      .values({
        name: user?.name ? `${user.name}'s workspace` : "My workspace",
        slug: `personal-${userId}`,
        createdAt: now,
      })
      .returning({ id: organizations.id });
    if (!org) throw new Error("creating the workspace returned no row");
    await tx.insert(members).values({
      organizationId: org.id,
      userId,
      role: "owner",
      createdAt: now,
    });
    return { organizationId: org.id, role: "owner" };
  });
}

/** The user's role in the organization, or undefined if they aren't a member. */
export async function roleIn(organizationId: string, userId: string) {
  const [member] = await db
    .select({ role: members.role })
    .from(members)
    .where(
      and(
        eq(members.organizationId, organizationId),
        eq(members.userId, userId),
      ),
    );
  return member?.role;
}

/**
 * Before an account is deleted: delete the organizations it's the only member of, which deletes
 * their data too. In a shared organization the user only loses their membership.
 */
export async function deleteSoleOrganizations(userId: string) {
  const { rows } = await db.execute<{ id: string }>(sql`
    delete from ${organizations} o
    where exists (select 1 from ${members} m where m.organization_id = o.id and m.user_id = ${userId})
      and not exists (select 1 from ${members} m where m.organization_id = o.id and m.user_id <> ${userId})
    returning o.id`);
  // The rows cascade; the uploaded files don't, and customer documents mustn't outlive the account.
  for (const { id } of rows)
    await rm(path.join(DATA_DIR, "documents", id), {
      recursive: true,
      force: true,
    });
}

import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { eq, sql } from "drizzle-orm";
import { describe, expect, test } from "vitest";

import { db } from "@/db";
import { auditLogs, members, organizations, users } from "@/db/schema";
import { DATA_DIR } from "@/env";
import {
  deleteSoleOrganizations,
  startingOrganization,
} from "@/server/organizations";
import { withOrg } from "@/server/tenancy";

async function newUser(name: string) {
  const [user] = await db
    .insert(users)
    .values({ name, email: `${crypto.randomUUID()}@example.com` })
    .returning({ id: users.id });
  return user!.id;
}

describe("organizations", () => {
  test("the first sign-in creates a personal workspace with the user as owner; later ones reuse it", async () => {
    const userId = await newUser("Asha Rao");

    const first = await startingOrganization(userId);
    const again = await startingOrganization(userId);

    expect(first.role).toBe("owner");
    expect(again).toEqual(first);
    const [org] = await db
      .select({ name: organizations.name })
      .from(organizations)
      .where(eq(organizations.id, first.organizationId));
    expect(org?.name).toBe("Asha Rao's workspace");
  });

  test("deleting an account deletes the workspaces only it belongs to, with their data", async () => {
    const leaving = await newUser("Leaving");
    const staying = await newUser("Staying");
    const personal = (await startingOrganization(leaving)).organizationId;
    const shared = (await startingOrganization(staying)).organizationId;
    await db.insert(members).values({
      organizationId: shared,
      userId: leaving,
      role: "member",
      createdAt: new Date(),
    });
    await withOrg(personal, (tx) =>
      tx.insert(auditLogs).values({ organizationId: personal, action: "test" }),
    );
    const folder = (org: string) => path.join(DATA_DIR, "documents", org);
    for (const org of [personal, shared]) {
      await mkdir(folder(org), { recursive: true });
      await writeFile(path.join(folder(org), "upload"), "price list");
    }

    await deleteSoleOrganizations(leaving);

    const left = await db.select({ id: organizations.id }).from(organizations);
    expect(left.map((o) => o.id)).not.toContain(personal);
    expect(left.map((o) => o.id)).toContain(shared);
    expect(
      await withOrg(personal, (tx) => tx.select().from(auditLogs)),
    ).toEqual([]);
    expect(existsSync(folder(personal))).toBe(false); // uploaded files go too
    expect(existsSync(folder(shared))).toBe(true);
  });
});

describe("tenant isolation (row-level security)", () => {
  test("an organization sees only its own rows, and nothing without a scope", async () => {
    const a = (await startingOrganization(await newUser("A"))).organizationId;
    const b = (await startingOrganization(await newUser("B"))).organizationId;
    await withOrg(a, (tx) =>
      tx.insert(auditLogs).values({ organizationId: a, action: "a.did" }),
    );
    await withOrg(b, (tx) =>
      tx.insert(auditLogs).values({ organizationId: b, action: "b.did" }),
    );

    const seenByA = await withOrg(a, (tx) => tx.select().from(auditLogs));
    expect(seenByA.map((r) => r.action)).toEqual(["a.did"]);
    expect(await db.select().from(auditLogs)).toEqual([]); // no withOrg, no rows
  });

  test("an organization can't write rows into another one", async () => {
    const a = (await startingOrganization(await newUser("A2"))).organizationId;
    const b = (await startingOrganization(await newUser("B2"))).organizationId;

    await expect(
      withOrg(a, (tx) =>
        tx.insert(auditLogs).values({ organizationId: b, action: "sneaky" }),
      ),
    ).rejects.toThrow();
  });

  test("every table with organization_id has row-level security enabled and forced", async () => {
    const result = await db.execute<{
      table: string;
      enabled: boolean;
      forced: boolean;
    }>(sql`
      select c.relname as table, c.relrowsecurity as enabled, c.relforcerowsecurity as forced
      from pg_class c
      join information_schema.columns col on col.table_name = c.relname and col.column_name = 'organization_id'
      where c.relkind = 'r' and col.table_schema = 'public'`);
    const tenantTables = result.rows.filter(
      (t) => !["members", "invitations", "document_jobs"].includes(t.table),
    );

    expect(tenantTables.map((t) => t.table)).toContain("audit_logs");
    for (const t of tenantTables)
      expect(t, t.table).toMatchObject({ enabled: true, forced: true });
  });

  test("document_jobs, the one tenant-keyed table without RLS, holds ids and status only", async () => {
    const result = await db.execute<{ column_name: string }>(sql`
      select column_name from information_schema.columns where table_name = 'document_jobs' order by column_name`);
    expect(result.rows.map((r) => r.column_name)).toEqual([
      "attempts",
      "created_at",
      "document_id",
      "id",
      "locked_at",
      "organization_id",
      "status",
    ]);
  });
});

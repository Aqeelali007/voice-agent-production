import { sql } from "drizzle-orm";
import { pgPolicy, uuid } from "drizzle-orm/pg-core";

import { organizations } from "./auth";

// Every tenant table uses both helpers below, and its migration adds
// `ALTER TABLE … FORCE ROW LEVEL SECURITY` (the app role owns its tables).
// tenancy.test.ts fails if a table with organization_id misses either.

/** The organization a row belongs to. Deleting the organization deletes its rows. */
export const organizationId = () =>
  uuid("organization_id")
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" });

const inCurrentOrg = sql`organization_id = nullif(current_setting('app.org_id', true), '')::uuid`;

/** Rows are visible and writable only inside `withOrg()` for their own organization. */
export const orgIsolation = () =>
  pgPolicy("org_isolation", {
    for: "all",
    using: inCurrentOrg,
    withCheck: inCurrentOrg,
  });

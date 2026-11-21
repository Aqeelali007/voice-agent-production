import { drizzle } from "drizzle-orm/node-postgres";

import * as schema from "./schema";
import { DATABASE_URL } from "./url";

/**
 * Postgres, connected as the `app` role (not a superuser), so row-level security applies to every
 * query. Tenant data is read and written through `withOrg` (src/server/tenancy.ts).
 */
export const db = drizzle(DATABASE_URL, { schema });

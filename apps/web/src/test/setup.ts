import { vi } from "vitest";

// Tests never reach real APIs (they spend the founder's credits): a test that needs one stubs fetch.
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (
    url.protocol.startsWith("http") &&
    !["localhost", "127.0.0.1"].includes(url.hostname)
  )
    return Promise.reject(
      new Error(`Tests never call real APIs (${url.host}): stub fetch.`),
    );
  return realFetch(input, init);
};

// Each test file gets its own in-memory Postgres (PGlite) with the app's migrations applied. Queries
// then run as `app`, a role without superuser rights, so row-level security applies as in production.
vi.mock("@/db", async () => {
  const { PGlite } = await import("@electric-sql/pglite");
  const { vector } = await import("@electric-sql/pglite-pgvector");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { migrate } = await import("drizzle-orm/pglite/migrator");
  const schema = await import("@/db/schema");

  const client = new PGlite({ extensions: { vector } });
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: "drizzle" });
  await client.exec(`
    create role app;
    grant usage on schema public to app;
    grant select, insert, update, delete on all tables in schema public to app;
    grant execute on function route_phone_number(text) to app; -- owned by the migrating superuser, like production's DBA-owned one
    grant execute on function due_managed_numbers(timestamptz) to app;
    grant execute on function stale_managed_calls(timestamptz) to app;
    set role app;
  `);
  return { db };
});

// connection() marks "render at request time" and throws outside a Next.js request; tests have none.
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: async () => {},
}));

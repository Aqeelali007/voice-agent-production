// A throwaway test user with a signed-in session, for checking signed-in pages in a browser on
// localhost without a Google account. Uses Better Auth's testUtils plugin in a test-only auth
// instance; the app's own config (src/server/auth.ts) never includes it.
//
//   node scripts/test-session.mts            → prints {"userId", "cookies"} as JSON
//   node scripts/test-session.mts --delete <userId>   → deletes the user and its personal workspace
//
// Run from apps/web against the local Docker database; refuses any BETTER_AUTH_URL but localhost.
import { rm } from "node:fs/promises";
import path from "node:path";

import nextEnv from "@next/env"; // CommonJS: no named exports under Node's ESM loader
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { organization, testUtils } from "better-auth/plugins";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";

import * as schema from "../src/db/schema/auth.ts";

const { combinedEnv } = nextEnv.loadEnvConfig(`${process.cwd()}/../..`, false, {
  info: () => {},
  error: console.error,
});
const env = (name: string) =>
  process.env[name] || combinedEnv[name] || undefined;

const baseURL = new URL(env("BETTER_AUTH_URL") ?? "http://localhost:3000");
if (!["localhost", "127.0.0.1"].includes(baseURL.hostname))
  throw new Error("test sessions are only for localhost");

const db = drizzle(
  env("DATABASE_URL") ?? "postgres://app:app@localhost:5432/voice_agents",
  {
    schema,
  },
);
const auth = betterAuth({
  baseURL: baseURL.origin,
  secret: env("BETTER_AUTH_SECRET"),
  database: drizzleAdapter(db, { provider: "pg", schema, usePlural: true }),
  advanced: { database: { generateId: "uuid" } },
  plugins: [organization(), testUtils()],
});
const test = (await auth.$context).test;

if (process.argv[2] === "--delete") {
  const userId = process.argv[3];
  if (!userId) throw new Error("usage: --delete <userId>");
  // Same rule as account deletion (deleteSoleOrganizations): workspaces only this user belongs to
  // go with it, uploaded files included.
  const { rows } = await db.execute<{ id: string }>(sql`
    delete from organizations o
    where exists (select 1 from members m where m.organization_id = o.id and m.user_id = ${userId})
      and not exists (select 1 from members m where m.organization_id = o.id and m.user_id <> ${userId})
    returning o.id`);
  const dataDir =
    env("DATA_DIR") ?? path.resolve(process.cwd(), "..", "..", "data");
  for (const { id } of rows)
    await rm(path.join(dataDir, "documents", id), {
      recursive: true,
      force: true,
    });
  await test.deleteUser(userId);
  console.log(JSON.stringify({ deleted: userId }));
} else {
  const user = await test.saveUser(
    test.createUser({
      name: "Test User",
      email: `test-${crypto.randomUUID()}@example.test`,
    }),
  );
  const { cookies } = await test.login({ userId: user.id });
  console.log(JSON.stringify({ userId: user.id, cookies }));
}
await db.$client.end();

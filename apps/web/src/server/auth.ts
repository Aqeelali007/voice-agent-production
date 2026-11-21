import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { organization } from "better-auth/plugins";

import { db } from "@/db";
import * as schema from "@/db/schema/auth";
import { env } from "@/env";
import {
  deleteSoleOrganizations,
  startingOrganization,
} from "@/server/organizations";

const clientId = env("GOOGLE_CLIENT_ID");
const clientSecret = env("GOOGLE_CLIENT_SECRET");

/** Sign-in needs a Google OAuth client; without one the sign-in page says what to set. */
export const googleSignInConfigured = Boolean(clientId && clientSecret);

// Sessions: HTTP-only cookies (Secure on https, SameSite=Lax), 7-day expiry refreshed daily.
// CSRF: Better Auth refuses cookie-carrying POSTs whose Origin isn't BETTER_AUTH_URL, and any
// callback URL off this site. OAuth sign-in uses state + PKCE.
export const auth = betterAuth({
  baseURL: env("BETTER_AUTH_URL"),
  secret: env("BETTER_AUTH_SECRET"),
  database: drizzleAdapter(db, { provider: "pg", schema, usePlural: true }),
  advanced: { database: { generateId: "uuid" } },
  socialProviders:
    clientId && clientSecret ? { google: { clientId, clientSecret } } : {},
  // We only sign in with Google; any provider tokens kept are encrypted at rest.
  account: { encryptOAuthTokens: true },
  user: {
    deleteUser: {
      enabled: true,
      beforeDelete: (user) => deleteSoleOrganizations(user.id),
    },
  },
  databaseHooks: {
    session: {
      create: {
        // Every session starts in an organization; the first one creates the personal workspace.
        before: async (session) => ({
          data: {
            ...session,
            activeOrganizationId: (await startingOrganization(session.userId))
              .organizationId,
          },
        }),
      },
    },
  },
  plugins: [organization(), nextCookies()], // nextCookies must stay last
});

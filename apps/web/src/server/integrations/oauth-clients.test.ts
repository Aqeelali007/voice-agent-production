import { randomBytes } from "node:crypto";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { db } from "@/db";
import { integrationOAuthClients, users } from "@/db/schema";
import {
  loadOAuthClient,
  oauthClientStatus,
  oauthRedirectUri,
  saveOAuthClient,
} from "@/server/integrations/oauth-clients";
import { startingOrganization } from "@/server/organizations";
import { withOrg } from "@/server/tenancy";

beforeEach(() => {
  vi.stubEnv("CREDENTIALS_KEY", randomBytes(32).toString("base64"));
  vi.stubEnv("BETTER_AUTH_URL", "https://app.example.test");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function newScope() {
  const [user] = await db
    .insert(users)
    .values({ name: "Owner", email: `${crypto.randomUUID()}@example.com` })
    .returning({ id: users.id });
  return { userId: user!.id, ...(await startingOrganization(user!.id)) };
}

const INPUT = {
  clientId: "my-client-id",
  clientSecret: "super-secret-value",
  region: "in",
};

describe("workspace OAuth clients", () => {
  test("derives the redirect URI from the app base URL, without a double slash", () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://app.example.test/");
    // A malformed value counts as unset; an empty one would fall back to the developer's repo-root .env.
    vi.stubEnv("GOOGLE_INTEGRATION_REDIRECT_URI", "unset");
    expect(oauthRedirectUri("google_calendar")).toBe(
      "https://app.example.test/api/integrations/google/callback",
    );
    expect(oauthRedirectUri("zoho_crm")).toBe(
      "https://app.example.test/api/integrations/zoho/callback",
    );
  });

  test("an operator redirect override applies to Google only, never Zoho", () => {
    vi.stubEnv("GOOGLE_INTEGRATION_CLIENT_ID", "id");
    vi.stubEnv("GOOGLE_INTEGRATION_CLIENT_SECRET", "secret");
    vi.stubEnv(
      "GOOGLE_INTEGRATION_REDIRECT_URI",
      "https://other.example.test/cb",
    );
    expect(oauthRedirectUri("google_sheets")).toBe(
      "https://other.example.test/cb",
    );
    expect(oauthRedirectUri("zoho_crm")).toBe(
      "https://app.example.test/api/integrations/zoho/callback",
    );
  });

  test("rejects non-managers without storing anything", async () => {
    const scope = { ...(await newScope()), role: "member" };
    const result = await saveOAuthClient(scope, "zoho_crm", INPUT);
    expect(result.saved).toBeUndefined();
    expect(result.error).toBeTruthy();
    expect((await oauthClientStatus(scope, "zoho_crm")).saved).toBe(false);
  });

  test("stores the secret encrypted, never returns it, and never logs it", async () => {
    const logs = [
      vi.spyOn(console, "log"),
      vi.spyOn(console, "error"),
      vi.spyOn(console, "warn"),
    ];
    const scope = await newScope();
    const result = await saveOAuthClient(scope, "zoho_crm", INPUT);
    expect(result).toEqual({ saved: true });

    const status = await oauthClientStatus(scope, "zoho_crm");
    expect(status.saved).toBe(true);
    expect(JSON.stringify(status)).not.toContain("super-secret-value");
    expect(JSON.stringify(result)).not.toContain("super-secret-value");

    const [row] = await withOrg(scope.organizationId, (tx) =>
      tx.select().from(integrationOAuthClients),
    );
    expect(row!.clientSecret).not.toContain("super-secret-value");
    expect((await loadOAuthClient(scope, "zoho_crm"))?.clientSecret).toBe(
      "super-secret-value",
    );
    for (const log of logs)
      expect(JSON.stringify(log.mock.calls)).not.toContain("super-secret");
  });

  test("replaces an existing client in place", async () => {
    const scope = await newScope();
    await saveOAuthClient(scope, "zoho_crm", INPUT);
    await saveOAuthClient(scope, "zoho_crm", {
      clientId: "new-id",
      clientSecret: "new-secret",
      region: "in",
    });
    const rows = await withOrg(scope.organizationId, (tx) =>
      tx.select().from(integrationOAuthClients),
    );
    expect(rows).toHaveLength(1);
    expect(await loadOAuthClient(scope, "zoho_crm")).toMatchObject({
      clientId: "new-id",
      clientSecret: "new-secret",
    });
  });

  test("is isolated per workspace", async () => {
    const a = await newScope();
    const b = await newScope();
    await saveOAuthClient(a, "zoho_crm", INPUT);
    expect(await loadOAuthClient(b, "zoho_crm")).toBeUndefined();
    expect((await oauthClientStatus(b, "zoho_crm")).saved).toBe(false);
  });

  test("validates input and Zoho's region allowlist", async () => {
    const scope = await newScope();
    expect(
      (
        await saveOAuthClient(scope, "zoho_crm", {
          clientId: "",
          clientSecret: "x",
        })
      ).error,
    ).toBeTruthy();
    expect((await saveOAuthClient(scope, "zoho_crm", {})).error).toBeTruthy();
    expect(
      (
        await saveOAuthClient(scope, "zoho_crm", {
          ...INPUT,
          region: undefined,
        })
      ).error,
    ).toBeTruthy();
    expect(
      (
        await saveOAuthClient(scope, "zoho_crm", {
          ...INPUT,
          region: "evil.example",
        })
      ).error,
    ).toBeTruthy();
    expect(
      await saveOAuthClient(scope, "zoho_crm", { ...INPUT, region: "EU" }),
    ).toEqual({ saved: true });
    expect((await oauthClientStatus(scope, "zoho_crm")).region).toBe("eu");
  });

  test("a secret that can't be decrypted is treated as missing", async () => {
    const scope = await newScope();
    await saveOAuthClient(scope, "zoho_crm", INPUT);
    vi.stubEnv("CREDENTIALS_KEY", randomBytes(32).toString("base64"));
    expect(await loadOAuthClient(scope, "zoho_crm")).toBeUndefined();
  });
});

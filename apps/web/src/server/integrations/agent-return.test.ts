import { readFileSync } from "node:fs";

import type { AgentSpec } from "@voice/agent-config";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { GET as zohoCallback } from "@/app/api/integrations/zoho/callback/route";
import { GET as zohoStart } from "@/app/api/integrations/zoho/start/route";
import { db } from "@/db";
import { agentVersions, integrations, users } from "@/db/schema";
import { createAgent, getAgent } from "@/server/agents/agents";
import { OAuthSecurityError } from "@/server/integrations/oauth";
import * as zoho from "@/server/integrations/providers/zoho";
import { startingOrganization } from "@/server/organizations";
import * as tenancy from "@/server/tenancy";
import { type OrgScope, withOrg } from "@/server/tenancy";

const APP = "https://app.example.test";
const STATE = "state-from-this-attempt";
const CALLBACK = `${APP}/api/integrations/zoho/callback`;

beforeEach(() => {
  vi.stubEnv("BETTER_AUTH_URL", APP);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const gasSpec = (): AgentSpec =>
  JSON.parse(
    readFileSync(
      new URL(
        "../../../../../packages/agent-config/fixtures/spec/valid/gas-support-telugu.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );

async function newScope(role = "owner"): Promise<OrgScope> {
  const [user] = await db
    .insert(users)
    .values({ name: "Owner", email: `${crypto.randomUUID()}@example.com` })
    .returning({ id: users.id });
  return { userId: user!.id, ...(await startingOrganization(user!.id)), role };
}

/** A workspace with a ready Zoho connection and an agent whose draft has no tools yet. */
async function world() {
  const scope = await newScope();
  const agentId = await createAgent(scope);
  const found = (await getAgent(scope, agentId))!;
  await withOrg(scope.organizationId, async (tx) => {
    await tx
      .update(agentVersions)
      .set({ spec: { ...gasSpec(), tools: [] } })
      .where(eq(agentVersions.id, found.agent.draftVersionId!));
    await tx.insert(integrations).values({
      organizationId: scope.organizationId,
      name: "Zoho",
      provider: "zoho_crm",
      connectionStatus: "connected",
      providerAccountId: "zoho-account",
      grantedScopes: [
        "ZohoCRM.modules.leads.CREATE",
        "ZohoCRM.modules.leads.UPDATE",
      ],
      connectionSettings: {},
      method: "GET",
      url: "https://zoho.example.test",
    });
  });
  return { scope, agentId };
}

const draftActions = async (scope: OrgScope, agentId: string) =>
  ((await getAgent(scope, agentId))!.spec!.tools ?? [])
    .filter((t) => t.action_id)
    .map((t) => t.action_id);

const callback = (cookie?: string, state = STATE) =>
  zohoCallback(
    new Request(`${CALLBACK}?code=c&state=${state}`, {
      headers: cookie ? { cookie } : {},
    }),
  );
const clearsCookie = (response: Response) =>
  /integration_agent=;/.test(response.headers.get("set-cookie") ?? "");

describe("connecting a service from an agent's Actions page", () => {
  test("start remembers the agent bound to this attempt's OAuth state, httpOnly", async () => {
    const w = await world();
    vi.spyOn(tenancy, "requireOrg").mockResolvedValue(w.scope);
    vi.spyOn(zoho, "startZohoOAuth").mockResolvedValue(
      `https://accounts.zoho.in/oauth/v2/auth?state=${STATE}`,
    );
    const response = await zohoStart(
      new Request(`${APP}/api/integrations/zoho/start?agent=${w.agentId}`),
    );
    const cookie = response.headers.get("set-cookie")!;
    expect(cookie).toContain(`integration_agent=${w.agentId}.${STATE}`);
    expect(cookie.toLowerCase()).toContain("httponly");
  });

  test("a successful callback with the matching cookie attaches every action to the draft only, then clears the cookie", async () => {
    const w = await world();
    vi.spyOn(tenancy, "requireOrg").mockResolvedValue(w.scope);
    vi.spyOn(zoho, "completeZohoOAuth").mockResolvedValue({
      integrationId: "x",
      providerAccountId: "zoho-account",
    } as never);
    const response = await callback(`integration_agent=${w.agentId}.${STATE}`);
    expect(response.headers.get("location")).toBe(
      `${APP}/agents/${w.agentId}/tools`,
    );
    expect((await draftActions(w.scope, w.agentId)).sort()).toEqual([
      "create_lead",
      "update_lead",
    ]);
    expect((await getAgent(w.scope, w.agentId))!.agent.deployedVersionId).toBe(
      null,
    );
    expect(clearsCookie(response)).toBe(true);
  });

  test("a cookie from another OAuth attempt (state mismatch) attaches nothing but is cleared", async () => {
    const w = await world();
    vi.spyOn(tenancy, "requireOrg").mockResolvedValue(w.scope);
    vi.spyOn(zoho, "completeZohoOAuth").mockResolvedValue({} as never);
    const response = await callback(
      `integration_agent=${w.agentId}.some-other-state`,
    );
    expect(response.headers.get("location")).toContain("oauth=connected");
    expect(await draftActions(w.scope, w.agentId)).toEqual([]);
    expect(clearsCookie(response)).toBe(true);
  });

  test("another workspace's agent is never attached", async () => {
    const mine = await world();
    const theirs = await world();
    vi.spyOn(tenancy, "requireOrg").mockResolvedValue(mine.scope);
    vi.spyOn(zoho, "completeZohoOAuth").mockResolvedValue({} as never);
    const response = await callback(
      `integration_agent=${theirs.agentId}.${STATE}`,
    );
    expect(response.headers.get("location")).toContain(
      "/integrations/connect/",
    );
    expect(await draftActions(theirs.scope, theirs.agentId)).toEqual([]);
    expect(clearsCookie(response)).toBe(true);
  });

  test("a failed callback attaches nothing and clears the cookie", async () => {
    const w = await world();
    vi.spyOn(tenancy, "requireOrg").mockResolvedValue(w.scope);
    vi.spyOn(zoho, "completeZohoOAuth").mockRejectedValue(
      new OAuthSecurityError("invalid_state"),
    );
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const response = await callback(`integration_agent=${w.agentId}.${STATE}`);
    expect(response.headers.get("location")).toContain("reconnect_required");
    expect(await draftActions(w.scope, w.agentId)).toEqual([]);
    expect(clearsCookie(response)).toBe(true);
  });

  test("a non-manager attaches nothing, and the cookie is still cleared", async () => {
    const w = await world();
    vi.spyOn(tenancy, "requireOrg").mockResolvedValue({
      ...w.scope,
      role: "member",
    });
    const complete = vi.spyOn(zoho, "completeZohoOAuth");
    const response = await callback(`integration_agent=${w.agentId}.${STATE}`);
    expect(complete).not.toHaveBeenCalled();
    expect(await draftActions(w.scope, w.agentId)).toEqual([]);
    expect(clearsCookie(response)).toBe(true);
  });
});

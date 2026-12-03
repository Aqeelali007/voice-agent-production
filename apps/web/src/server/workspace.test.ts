import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import type { AgentSpec } from "@voice/agent-config";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { db } from "@/db";
import {
  agents,
  agentVersions,
  auditLogs,
  calls,
  creationSessions,
  integrationCredentials,
  rateLimits,
  users,
} from "@/db/schema";
import { createAgent } from "@/server/agents/agents";
import { bakeryResponse } from "@/server/builder/bakery-response";
import { endCall, startCall } from "@/server/calls/calls";
import { saveIntegration } from "@/server/integrations/integrations";
import { startingOrganization } from "@/server/organizations";
import { LIMITS, overLimit } from "@/server/rate-limit";
import type { Session } from "@/server/runtime/session";
import { type OrgScope, withOrg } from "@/server/tenancy";
import {
  callRetention,
  exportWorkspace,
  setCallRetention,
} from "@/server/workspace";

// Rate limits, call retention and data export, against the test database; nothing leaves the test.

const DAY_MS = 24 * 60 * 60 * 1000;

const gasSpec = (): AgentSpec =>
  JSON.parse(
    readFileSync(
      new URL(
        "../../../../packages/agent-config/fixtures/spec/valid/gas-support-telugu.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );

/** An owner's workspace with a designed agent, and a call session for it. */
async function workspace() {
  const [user] = await db
    .insert(users)
    .values({ name: "Asha", email: `${randomUUID()}@example.com` })
    .returning({ id: users.id });
  const scope: OrgScope = {
    userId: user!.id,
    ...(await startingOrganization(user!.id)),
  };
  const agentId = await createAgent(scope);
  const version = await withOrg(scope.organizationId, async (tx) => {
    const [agent] = await tx
      .select()
      .from(agents)
      .where(eq(agents.id, agentId));
    await tx
      .update(agentVersions)
      .set({ spec: gasSpec() })
      .where(eq(agentVersions.id, agent!.draftVersionId!));
    return agent!.draftVersionId!;
  });
  const session = (): Session => ({
    sid: randomUUID(),
    org: scope.organizationId,
    user: scope.userId,
    agent: agentId,
    version,
    exp: Math.floor(Date.now() / 1000) + 3600,
  });
  return { scope, agentId, session };
}

const END = {
  status: "ended" as const,
  language: "te-IN",
  outcome: "ended" as const,
  collected: {},
  events: [{ type: "heard", text: "Where is my cylinder?" }],
  latency: [],
  failure_reason: null,
};

/** A finished call that started `daysAgo` days ago. */
async function callFrom(
  daysAgo: number,
  { scope, session }: Awaited<ReturnType<typeof workspace>>,
) {
  const s = session();
  await startCall(s, { mode: "text" });
  await withOrg(scope.organizationId, (tx) =>
    tx
      .update(calls)
      .set({ startedAt: new Date(Date.now() - daysAgo * DAY_MS) })
      .where(eq(calls.id, s.sid)),
  );
  await withOrg(scope.organizationId, (tx) =>
    tx
      .update(calls)
      .set({ status: "ended", endedAt: new Date() })
      .where(eq(calls.id, s.sid)),
  );
  return s.sid;
}

const callIds = (scope: OrgScope) =>
  withOrg(scope.organizationId, (tx) =>
    tx.select({ id: calls.id }).from(calls),
  ).then((rows) => rows.map((r) => r.id).sort());

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("rate limits", () => {
  test("each user gets an action's uses per window, then a wait; a new window starts afresh", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-13T10:15:00Z"));
    const [uses] = LIMITS["workspace.export"];
    const asha = randomUUID();
    for (let i = 0; i < uses; i++)
      expect(await overLimit("workspace.export", asha)).toBeUndefined();

    expect(await overLimit("workspace.export", asha)).toBe(
      "You've done that many times in a short while. Try again in 45 minutes.",
    );
    expect(await overLimit("workspace.export", randomUUID())).toBeUndefined(); // another user
    expect(await overLimit("test.call", asha)).toBeUndefined(); // another action

    vi.setSystemTime(new Date("2026-11-13T11:00:00Z"));
    expect(await overLimit("workspace.export", asha)).toBeUndefined();
    const windows = await db
      .select()
      .from(rateLimits)
      .where(eq(rateLimits.key, `workspace.export:${asha}`));
    expect(windows).toMatchObject([{ hits: 1 }]); // the spent window is gone
  });
});

describe("call retention", () => {
  test("an owner's retention deletes older calls at once and as new calls end; other workspaces keep theirs", async () => {
    const ws = await workspace();
    const other = await workspace();
    const old = await callFrom(40, ws);
    const recent = await callFrom(10, ws);
    const elsewhere = await callFrom(40, other);
    expect(await callRetention(ws.scope)).toBeNull(); // kept until deleted, until set

    expect(await setCallRetention(ws.scope, 30)).toEqual({});

    expect(await callRetention(ws.scope)).toBe(30);
    expect(await callIds(ws.scope)).toEqual([recent]);
    expect(await callIds(other.scope)).toEqual([elsewhere]);
    expect(old).toBeDefined();

    // A call ending later sweeps out records that have expired since.
    const aged = await callFrom(31, ws);
    const s = ws.session();
    await startCall(s, { mode: "voice" });
    await endCall(s, END);
    expect(await callIds(ws.scope)).toEqual([recent, s.sid].sort());
    expect(aged).toBeDefined();

    const log = await withOrg(ws.scope.organizationId, (tx) =>
      tx
        .select({ action: auditLogs.action, data: auditLogs.data })
        .from(auditLogs)
        .where(eq(auditLogs.action, "workspace.retention_changed")),
    );
    expect(log).toEqual([
      { action: "workspace.retention_changed", data: { days: 30 } },
    ]);
  });

  test("only owners and admins change it, to one of the offered periods", async () => {
    const { scope } = await workspace();
    expect(await setCallRetention({ ...scope, role: "member" }, 30)).toEqual({
      error: "Only the workspace's owners and admins can change this.",
    });
    expect(await setCallRetention(scope, 7)).toEqual({
      error: "Choose how long to keep call records.",
    });
    expect(await setCallRetention({ ...scope, role: "admin" }, null)).toEqual(
      {},
    );
    expect(await callRetention(scope)).toBeNull();
  });
});

describe("data export", () => {
  beforeEach(() => {
    vi.stubEnv("CREDENTIALS_KEY", randomBytes(32).toString("base64"));
  });

  test("an owner gets all of the workspace's data, without integration secrets or other workspaces", async () => {
    const ws = await workspace();
    const other = await workspace();
    const call = await callFrom(1, ws);
    await callFrom(1, other);
    const making = {
      id: randomUUID(),
      status: "ready" as const,
      response: bakeryResponse(),
      answers: { payment: { skipped: false, options: ["Cash"], text: "" } },
      promptEdit: "My own words",
      runId: randomUUID(),
      runStartedAt: new Date(),
    };
    for (const [{ scope }, description] of [
      [ws, "We're a bakery."],
      [other, "Another workspace's own words"],
    ] as const)
      await withOrg(scope.organizationId, (tx) =>
        tx.insert(creationSessions).values({
          ...making,
          description,
          organizationId: scope.organizationId,
          createdBy: scope.userId,
        }),
      );
    const saved = await saveIntegration(ws.scope, undefined, {
      name: "Orders",
      method: "GET",
      url: "https://orders.example.in/status",
      auth: "bearer",
      secret: "tok_secret_123",
    });
    if (!("id" in saved)) throw new Error(saved.error);
    const [stored] = await withOrg(ws.scope.organizationId, (tx) =>
      tx.select().from(integrationCredentials),
    );

    const data = await exportWorkspace(ws.scope);

    expect(data).toMatchObject({
      workspace: { id: ws.scope.organizationId },
      agents: [{ id: ws.agentId }],
      calls: [{ id: call }],
      integrations: [{ name: "Orders", auth: "bearer" }],
    });
    expect(data!.agentVersions).toHaveLength(1);
    expect(data!.creationSessions).toMatchObject([
      { ...making, description: "We're a bakery." },
    ]);
    const text = JSON.stringify(data);
    expect(text).not.toContain("tok_secret_123");
    expect(text).not.toContain(stored!.secret);
    expect(text).not.toContain(other.agentId);
    expect(text).not.toContain("Another workspace's own words");
    const log = await withOrg(ws.scope.organizationId, (tx) =>
      tx
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.action, "workspace.exported")),
    );
    expect(log).toHaveLength(1);

    expect(await exportWorkspace({ ...ws.scope, role: "member" })).toBe(
      undefined,
    );
  });
});

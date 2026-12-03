import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import type { AgentSpec } from "@voice/agent-config";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { db } from "@/db";
import {
  agents,
  agentVersions,
  calls,
  documents,
  integrationExecutions,
  knowledgeChunks,
  knowledgeFacts,
  users,
} from "@/db/schema";
import { createAgent } from "@/server/agents/agents";
import { callEndpoint } from "@/server/integrations/http";
import { saveIntegration } from "@/server/integrations/integrations";
import { startingOrganization } from "@/server/organizations";
import {
  runTool,
  searchKnowledge,
  sessionSpec,
} from "@/server/runtime/runtime";
import {
  createSessionToken,
  phoneSessionToken,
  readSessionToken,
  type Session,
  startTestSession,
} from "@/server/runtime/session";
import { type OrgScope, withOrg } from "@/server/tenancy";

// Ollama and the business's API are simulated: no request leaves the test.
vi.mock("@/server/integrations/http", () => ({
  callEndpoint: vi.fn(async () => ({
    ok: true,
    status: 200,
    ms: 9,
    body: { status: "x".repeat(5000) },
  })),
}));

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

async function newScope(): Promise<OrgScope> {
  const [user] = await db
    .insert(users)
    .values({ name: "Owner", email: `${randomUUID()}@example.com` })
    .returning({ id: users.id });
  return { userId: user!.id, ...(await startingOrganization(user!.id)) };
}

/** A designed agent whose spec uses one ready document, plus the session a test call would get. */
async function designedAgent() {
  const scope = await newScope();
  const agentId = await createAgent(scope);
  const docId = randomUUID();
  const other = randomUUID();
  const spec = { ...gasSpec(), knowledge_sources: [{ document_id: docId }] };
  const version = await withOrg(scope.organizationId, async (tx) => {
    for (const [id, name] of [
      [docId, "prices.txt"],
      [other, "unused.txt"],
    ] as const)
      await tx.insert(documents).values({
        id,
        organizationId: scope.organizationId,
        fileName: name,
        mediaType: "text/plain",
        sizeBytes: 10,
        sha256: randomUUID(),
        storageKey: `documents/x/${id}`,
        status: "ready",
      });
    await tx.insert(knowledgeFacts).values([
      {
        organizationId: scope.organizationId,
        documentId: docId,
        kind: "price",
        subject: "19 kg cylinder",
        value: "Rs 1850",
        quote: "19 kg cylinder: Rs 1850",
      },
      {
        organizationId: scope.organizationId,
        documentId: other,
        kind: "hours",
        subject: "Sunday",
        value: "closed",
        quote: "Sunday: closed",
      },
    ]);
    const near = Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0));
    const far = Array.from({ length: 768 }, (_, i) => (i === 1 ? 1 : 0));
    await tx.insert(knowledgeChunks).values([
      {
        organizationId: scope.organizationId,
        documentId: docId,
        position: 0,
        page: 1,
        text: "19 kg cylinder: Rs 1850",
        embedding: near,
      },
      {
        organizationId: scope.organizationId,
        documentId: docId,
        position: 1,
        page: 2,
        text: "Delivery is free",
        embedding: far,
      },
      {
        organizationId: scope.organizationId,
        documentId: other,
        position: 0,
        page: 1,
        text: "Not this agent's",
        embedding: near,
      },
    ]);
    const [agent] = await tx
      .select()
      .from(agents)
      .where(eq(agents.id, agentId));
    await tx
      .update(agentVersions)
      .set({ spec })
      .where(eq(agentVersions.id, agent!.draftVersionId!));
    return agent!.draftVersionId!;
  });
  const session: Session = {
    sid: randomUUID(),
    org: scope.organizationId,
    user: scope.userId,
    agent: agentId,
    version,
    exp: Math.floor(Date.now() / 1000) + 600,
  };
  await withOrg(scope.organizationId, (tx) =>
    tx.insert(calls).values({
      id: session.sid,
      organizationId: scope.organizationId,
      agentId: session.agent,
      versionId: session.version,
      mode: "voice",
    }),
  );
  return { scope, agentId, session };
}

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.stubEnv("RUNTIME_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv("CREDENTIALS_KEY", randomBytes(32).toString("base64"));
  fetchMock = vi.fn(async () =>
    Response.json({
      data: [
        { embedding: Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)) },
      ],
    }),
  );
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.mocked(callEndpoint).mockClear();
});

describe("runtime session tokens", () => {
  const session: Session = {
    sid: randomUUID(),
    org: randomUUID(),
    user: randomUUID(),
    agent: randomUUID(),
    version: randomUUID(),
    exp: Math.floor(Date.now() / 1000) + 60,
  };

  test("a token reads back only while it's ours, unchanged and unexpired", () => {
    const token = createSessionToken(session);
    expect(readSessionToken(token)).toEqual(session);

    const [payload, signature] = token.split(".");
    const forged = Buffer.from(
      JSON.stringify({ ...session, org: randomUUID() }),
    ).toString("base64url");
    expect(readSessionToken(`${forged}.${signature}`)).toBeUndefined();
    expect(readSessionToken(`${payload}.${signature}x`)).toBeUndefined();
    expect(
      readSessionToken(createSessionToken({ ...session, exp: 1 })),
    ).toBeUndefined();
    expect(readSessionToken(undefined)).toBeUndefined();

    vi.stubEnv("RUNTIME_SECRET", randomBytes(32).toString("hex"));
    expect(readSessionToken(token)).toBeUndefined(); // another secret
  });

  test("a rehearse flag added or altered after signing is rejected, and unknown fields too", () => {
    const token = createSessionToken(session);
    const [, signature] = token.split(".");
    const resign = (extra: Record<string, unknown>) =>
      `${Buffer.from(JSON.stringify({ ...session, ...extra })).toString("base64url")}.${signature}`;
    expect(readSessionToken(resign({ rehearse: true }))).toBeUndefined();
    const rehearsal = createSessionToken({ ...session, rehearse: true });
    expect(readSessionToken(rehearsal)?.rehearse).toBe(true);
    const [, rehearsalSignature] = rehearsal.split(".");
    const altered = Buffer.from(
      JSON.stringify({ ...session, rehearse: false }),
    ).toString("base64url");
    expect(
      readSessionToken(`${altered}.${rehearsalSignature}`),
    ).toBeUndefined();
    // correctly signed but not in the schema: strictObject refuses it, and rehearse must be exactly true
    const extra = (fields: Record<string, unknown>) =>
      createSessionToken({ ...session, ...fields } as Session);
    expect(readSessionToken(extra({ admin: true }))).toBeUndefined();
    expect(readSessionToken(extra({ rehearse: false }))).toBeUndefined();
    expect(readSessionToken(extra({ rehearse: "true" }))).toBeUndefined();
  });

  test.each([
    ["no limit: Vobiz's 4 hours plus 5 minutes", undefined, 14_700],
    ["a short limit: an hour", 60, 3_600],
    ["55 minutes: an hour", 3_300, 3_600],
    ["just over 55 minutes: the limit plus 5 minutes", 3_301, 3_601],
    ["2 hours: the limit plus 5 minutes", 7_200, 7_500],
  ])("a phone call's token, %s", (_name, maxSeconds, seconds) => {
    const now = Date.UTC(2026, 11, 1, 10);
    vi.useFakeTimers({ toFake: ["Date"], now });
    const { sid: id, org, user, agent, version } = session;
    for (const resume of [undefined, "transfer_failed"] as const) {
      vi.setSystemTime(now);
      const token = phoneSessionToken({
        id,
        org,
        user,
        agent,
        version,
        maxSeconds,
        resume,
      });
      expect(readSessionToken(token)).toMatchObject({
        sid: id,
        exp: now / 1000 + seconds,
      });
      vi.setSystemTime(now + seconds * 1000);
      expect(readSessionToken(token)).toBeDefined();
      vi.setSystemTime(now + seconds * 1000 + 1);
      expect(readSessionToken(token)).toBeUndefined();
    }
  });

  test("a test session gives the console a token for the agent's current draft", async () => {
    const { scope, agentId, session: expected } = await designedAgent();

    const started = await startTestSession(scope, agentId);
    if (!started.token) throw new Error(started.error);
    expect(started.runtimeUrl).toBe("http://localhost:7860");
    expect(readSessionToken(started.token)).toMatchObject({
      org: scope.organizationId,
      user: scope.userId,
      agent: agentId,
      version: expected.version,
    });

    // Only an owner's or admin's rehearsal is signed as allowed to run actions on the draft.
    expect(readSessionToken(started.token)?.rehearse).toBe(true);
    const member = await startTestSession(
      { ...scope, role: "member" },
      agentId,
    );
    expect(readSessionToken(member.token)?.rehearse).toBeUndefined();

    expect(await startTestSession(await newScope(), agentId)).toEqual({
      error: "Generate the agent with the builder first.",
    });
  });
});

describe("the runtime API", () => {
  test("a session gets its own version's spec and only its documents' facts", async () => {
    const { session } = await designedAgent();

    const found = await sessionSpec(session);

    expect(found?.spec.agent.name).toBe(gasSpec().agent.name);
    expect(found?.facts).toEqual([
      { kind: "price", subject: "19 kg cylinder", value: "Rs 1850" },
    ]);
  });

  test("a session can't reach another workspace's agent", async () => {
    const { session } = await designedAgent();
    const stranger = await newScope();

    expect(
      await sessionSpec({ ...session, org: stranger.organizationId }),
    ).toBeUndefined();
    expect(
      await runTool(
        { ...session, org: stranger.organizationId },
        "get_price",
        {},
        randomUUID(),
      ),
    ).toMatchObject({
      ok: false,
    });
  });

  test("knowledge search asks Ollama for the query's vector and returns the agent's closest passages", async () => {
    const { session } = await designedAgent();

    const result = await searchKnowledge(
      session,
      "price of the big cylinder",
      2,
    );

    expect(result).toEqual({
      passages: [
        { text: "19 kg cylinder: Rs 1850", document: "prices.txt", page: 1 },
        { text: "Delivery is free", document: "prices.txt", page: 2 },
      ],
    });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("http://localhost:11434/v1/embeddings");
    expect(JSON.parse(init.body)).toEqual({
      model: "nomic-embed-text",
      input: "search_query: price of the big cylinder",
    });
  });

  test("without Ollama, search says so instead of guessing", async () => {
    const { session } = await designedAgent();
    fetchMock.mockRejectedValue(new Error("connection refused"));

    expect(await searchKnowledge(session, "price")).toEqual({
      error: "Knowledge search isn't available right now.",
    });
  });

  test("a tool runs through its integration, and its result is cut to fit the call", async () => {
    const { scope, session } = await designedAgent();
    const saved = await saveIntegration(scope, undefined, {
      name: "Prices",
      method: "POST",
      url: "https://prices.example.in/",
      auth: "none",
    });
    if (!("id" in saved)) throw new Error(saved.error);
    await withOrg(scope.organizationId, async (tx) => {
      const spec = { ...gasSpec(), knowledge_sources: [] };
      spec.tools = spec.tools.map((t) =>
        t.id === "get_price" ? { ...t, integration_id: saved.id } : t,
      );
      await tx
        .update(agentVersions)
        .set({ spec })
        .where(eq(agentVersions.id, session.version));
    });

    const result = await runTool(
      session,
      "get_price",
      { cylinder_size: 19 },
      randomUUID(),
    );

    expect(result).toMatchObject({ ok: true, status: 200 });
    expect(result.execution_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(result.result?.length).toBeGreaterThan(3900);
    expect(result.result?.length).toBeLessThanOrEqual(4001);
    expect(vi.mocked(callEndpoint).mock.calls[0]?.[0]).toMatchObject({
      input: { cylinder_size: 19 },
    });
    vi.mocked(callEndpoint).mockResolvedValueOnce({
      ok: false,
      status: 503,
      ms: 9,
      error: "busy",
    });
    const failed = await runTool(
      session,
      "get_price",
      { cylinder_size: 19 },
      randomUUID(),
    );
    // A failed run is never reported as success, and still points at its own record.
    expect(failed).toMatchObject({ ok: false, retryable: false });
    expect(failed.execution_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(failed.execution_id).not.toBe(result.execution_id);
    expect(await runTool(session, "no_such_tool", {}, randomUUID())).toEqual({
      ok: false,
      error: "The agent has no such tool.",
    });
  });
  test("a caller_confirmation tool runs only after a proposal is confirmed, once, and the history says so", async () => {
    const { scope, session } = await designedAgent();
    const saved = await saveIntegration(scope, undefined, {
      name: "Prices",
      method: "POST",
      url: "https://prices.example.in/",
      auth: "none",
    });
    if (!("id" in saved)) throw new Error(saved.error);
    await withOrg(scope.organizationId, async (tx) => {
      const spec = { ...gasSpec(), knowledge_sources: [] };
      spec.tools = spec.tools.map((t) =>
        t.id === "get_price"
          ? {
              ...t,
              integration_id: saved.id,
              confirmation_mode: "caller_confirmation" as const,
            }
          : t,
      );
      await tx
        .update(agentVersions)
        .set({ spec })
        .where(eq(agentVersions.id, session.version));
    });
    const key = randomUUID();
    const input = { cylinder_size: 19 };

    const first = await runTool(session, "get_price", input, key);
    expect(first).toMatchObject({ ok: false, needs_confirmation: true });
    expect(callEndpoint).not.toHaveBeenCalled();
    const proposal = (first as { proposal_id: string }).proposal_id;

    // a forged id, or a real one for other input, never runs it
    expect(
      await runTool(session, "get_price", input, key, "1.x"),
    ).toMatchObject({ needs_confirmation: true });
    expect(
      await runTool(session, "get_price", { cylinder_size: 5 }, key, proposal),
    ).toMatchObject({ needs_confirmation: true });
    expect(callEndpoint).not.toHaveBeenCalled();

    const done = await runTool(session, "get_price", input, key, proposal);
    expect(done).toMatchObject({ ok: true });
    expect(callEndpoint).toHaveBeenCalledTimes(1);
    const [row] = await withOrg(scope.organizationId, (tx) =>
      tx
        .select({ result: integrationExecutions.normalizedResult })
        .from(integrationExecutions)
        .where(eq(integrationExecutions.id, done.execution_id!)),
    );
    expect(row?.result?.confirmation?.proposalId).toBe(proposal);

    // the proposal can't run it a second time
    await runTool(session, "get_price", input, key, proposal);
    expect(callEndpoint).toHaveBeenCalledTimes(1);
  });
});

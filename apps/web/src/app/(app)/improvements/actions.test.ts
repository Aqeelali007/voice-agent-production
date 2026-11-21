import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import type { AgentSpec } from "@voice/agent-config";
import { eq } from "drizzle-orm";
import { after } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";

import {
  analyseCallAction,
  approveRecommendationAction,
  assignCommitmentAction,
  rejectRecommendationAction,
  snoozeRecommendationAction,
  updateCommitmentAction,
} from "@/app/(app)/improvements/actions";
import { db } from "@/db";
import {
  agents,
  agentVersions,
  callAnalyses,
  callCommitments,
  calls,
  recommendations,
  users,
} from "@/db/schema";
import { createAgent, getAgent } from "@/server/agents/agents";
import { listCommitments } from "@/server/improvements/commitments";
import {
  listImprovements,
  MIN_CALLS,
} from "@/server/improvements/recommendations";
import { startingOrganization } from "@/server/organizations";
import { type OrgScope, requireOrg, withOrg } from "@/server/tenancy";

// The page's actions with the session stubbed: the workspace comes from the session, never from the page, so
// another workspace's ids are refused. The data is stored directly; no model runs.
vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: async () => {},
  after: vi.fn(),
}));
vi.mock("@/server/tenancy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/tenancy")>()),
  requireOrg: vi.fn(),
}));

const spec = (): AgentSpec =>
  JSON.parse(
    readFileSync(
      new URL(
        "../../../../../../packages/agent-config/fixtures/spec/valid/gas-support-telugu.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );

async function signIn() {
  const [user] = await db
    .insert(users)
    .values({ name: "Asha", email: `${randomUUID()}@example.com` })
    .returning({ id: users.id });
  const scope: OrgScope = {
    userId: user!.id,
    ...(await startingOrganization(user!.id)),
  };
  vi.mocked(requireOrg).mockResolvedValue(scope);
  return scope;
}

/** A workspace with MIN_CALLS analysed calls showing one issue, its recommendation and one promise. */
async function workspace() {
  const scope = await signIn();
  const agentId = await createAgent(scope);
  const org = scope.organizationId;
  return withOrg(org, async (tx) => {
    const [agent] = await tx
      .update(agents)
      .set({ status: "READY_FOR_REVIEW" })
      .where(eq(agents.id, agentId))
      .returning();
    const versionId = agent!.draftVersionId!;
    await tx
      .update(agentVersions)
      .set({ spec: spec() })
      .where(eq(agentVersions.id, versionId));
    const callIds = Array.from({ length: MIN_CALLS }, () => randomUUID());
    for (const id of callIds) {
      await tx.insert(calls).values({
        id,
        organizationId: org,
        agentId,
        versionId,
        channel: "phone",
        mode: "text",
        status: "ended",
        events: [{ type: "heard", text: "Do you deliver on Sundays?" }],
      });
      await tx.insert(callAnalyses).values({
        callId: id,
        organizationId: org,
        agentId,
        status: "done",
        result: {
          outcome: "resolved",
          outcome_note: "Fine.",
          issues: [
            {
              kind: "missing_knowledge",
              step_id: "greet",
              quote: "",
              detail: "No Sunday hours.",
            },
          ],
          commitments: [],
        },
      });
    }
    const [rec] = await tx
      .insert(recommendations)
      .values({
        organizationId: org,
        agentId,
        key: "missing_knowledge:greet",
        title: "Sunday hours",
        why: "Asked often.",
        impact: "Fewer unanswered callers.",
        risks: "None.",
        change: { kind: "guardrail", after: "Say we deliver on Sundays." },
      })
      .returning();
    const [promise] = await tx
      .insert(callCommitments)
      .values({
        organizationId: org,
        callId: callIds[0]!,
        type: "callback",
        description: "Call back with the price.",
      })
      .returning();
    return { scope, agentId, callIds, recId: rec!.id, promiseId: promise!.id };
  });
}

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.append(key, value);
  return data;
};
const inDays = (days: number) =>
  new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);

beforeEach(() => vi.mocked(requireOrg).mockReset());

describe("the Improvement Center's actions", () => {
  test("Analyse saves the analysis at once and leaves the proposals for after the answer", async () => {
    const ws = await workspace();
    await withOrg(ws.scope.organizationId, (tx) =>
      tx.delete(callAnalyses).where(eq(callAnalyses.callId, ws.callIds[0]!)),
    );
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    vi.stubEnv("SARVAM_API_KEY", "test-key");
    const answer = {
      outcome: "resolved",
      outcome_note: "Fine.",
      issues: [],
      commitments: [],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          choices: [
            {
              finish_reason: "stop",
              message: { content: JSON.stringify(answer) },
            },
          ],
        }),
      ),
    );
    vi.mocked(after).mockClear();
    try {
      expect(await analyseCallAction(ws.callIds[0])).toEqual({});
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
    const [row] = await withOrg(ws.scope.organizationId, (tx) =>
      tx
        .select()
        .from(callAnalyses)
        .where(eq(callAnalyses.callId, ws.callIds[0]!)),
    );
    expect(row?.status).toBe("done");
    expect(after).toHaveBeenCalledTimes(1); // the refresh, after the answer
  });

  test("work on the session's own workspace", async () => {
    const ws = await workspace();

    expect(
      await snoozeRecommendationAction(
        ws.recId,
        {},
        form({ until: inDays(3) }),
      ),
    ).toEqual({});
    expect(
      await approveRecommendationAction(
        ws.recId,
        {},
        form({ text: "We deliver on Sundays too." }),
      ),
    ).toEqual({ done: "Added to version 1, a draft." }); // version 1 wasn't approved yet
    expect((await getAgent(ws.scope, ws.agentId))!.spec!.guardrails).toContain(
      "We deliver on Sundays too.",
    );
    expect(
      await updateCommitmentAction(
        ws.promiseId,
        {},
        form({
          status: "failed",
          failure_reason: "No answer.",
          retry_eligible: "on",
        }),
      ),
    ).toEqual({});
    expect(
      await assignCommitmentAction(
        ws.promiseId,
        {},
        form({ user: ws.scope.userId }),
      ),
    ).toEqual({ done: "Saved." });
    const [row] = await listCommitments(ws.scope);
    expect(row!.commitment).toMatchObject({
      status: "failed",
      failureReason: "No answer.",
      retryEligible: true,
      responsibleUserId: ws.scope.userId,
    });
  });

  test("refuse another workspace's ids and malformed ones, changing nothing", async () => {
    const ws = await workspace();
    await signIn(); // someone else, in their own workspace

    expect(
      await approveRecommendationAction(ws.recId, {}, form({ text: "x" })),
    ).toEqual({ error: "This recommendation doesn't exist." });
    expect(await rejectRecommendationAction(ws.recId)).toEqual({
      error: "This recommendation isn't open.",
    });
    expect(
      await snoozeRecommendationAction(
        ws.recId,
        {},
        form({ until: inDays(3) }),
      ),
    ).toEqual({ error: "This recommendation isn't open." });
    expect(await analyseCallAction(ws.callIds[0])).toEqual({
      error: "This call doesn't exist.",
    });
    expect(
      await updateCommitmentAction(ws.promiseId, {}, form({ status: "done" })),
    ).toEqual({ error: "This follow-up doesn't exist." });
    expect(
      await assignCommitmentAction(ws.promiseId, {}, form({ user: "" })),
    ).toEqual({ error: "This follow-up doesn't exist." });
    for (const bad of ["not-an-id", undefined, 42])
      expect(await rejectRecommendationAction(bad)).toEqual({
        error: "This doesn't exist.",
      });
    expect(
      await assignCommitmentAction(ws.promiseId, {}, form({ user: "me" })),
    ).toEqual({ error: "This doesn't exist." });

    const [rec] = (await listImprovements(ws.scope)).recommendations;
    expect(rec).toMatchObject({ status: "open", snoozedUntil: null });
    expect((await listCommitments(ws.scope))[0]!.commitment).toMatchObject({
      status: "open",
      responsibleUserId: null,
    });
    expect((await getAgent(ws.scope, ws.agentId))!.spec!.guardrails).toEqual(
      spec().guardrails,
    );
  });
});

import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import type { AgentSpec } from "@voice/agent-config";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { PATCH, POST, PUT } from "@/app/api/runtime/call/route";
import { db } from "@/db";
import { agents, agentVersions, calls, users } from "@/db/schema";
import { createAgent } from "@/server/agents/agents";
import {
  CallEnd,
  callResult,
  endCall,
  getCall,
  saveProgress,
  listCalls,
  startCall,
  summarize,
} from "@/server/calls/calls";
import { startingOrganization } from "@/server/organizations";
import { createSessionToken, type Session } from "@/server/runtime/session";
import { type OrgScope, withOrg } from "@/server/tenancy";

// The voice runtime's reports are simulated by calling what /api/runtime/call calls; the summary's model
// (Sarvam) is a stubbed fetch: no request leaves the test.

const SARVAM = "https://api.sarvam.ai/v2/chat/completions";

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

/** A designed agent and a call session for its version, as a test call's token carries it. */
async function callSession(spec: AgentSpec = gasSpec()) {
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
    exp: Math.floor(Date.now() / 1000) + 3600,
  };
  return { scope, agentId, session };
}

const EVENTS = [
  { type: "step", id: "greet", name: "Greeting", kind: "greeting" },
  { type: "said", text: "Namaskaram, Lakshmi Gas." },
  { type: "heard", text: "Where is my cylinder?" },
  { type: "backchannel", text: "హ్మ్.", language: "te-IN" }, // a kind the dashboard stores as it is
  { type: "collected", fields: { phone: "98480 12345" } },
  {
    type: "tool",
    tool: "check_delivery_status",
    name: "Check delivery status",
    input: { phone: "98480 12345" },
    ok: true,
    result: '{"status": "out for delivery"}',
    ms: 12,
  },
  { type: "said", text: "It's out for delivery today." },
  { type: "ended", outcome: "ended" },
];

const END = {
  status: "ended" as const,
  language: "te-IN",
  outcome: "ended" as const,
  collected: { phone: "98480 12345" },
  events: EVENTS,
  latency: [
    {
      stt_final: 410,
      llm_first_token: 900,
      tts_first_byte: 1180,
      audio_out: 1240,
      turn_type: "tool" as const,
      trace: {
        vad_stop: 250,
        stt_partial: 300,
        stt_final: 410,
        turn_complete: 330,
        user_turn_end: 420,
        llm_requests: [
          {
            start: 430,
            first_output: 510,
            provider_ttft: 80,
            first_token: null,
            ttft: null,
          },
          {
            start: 700,
            first_output: 790,
            provider_ttft: 90,
            first_token: 900,
            ttft: 200,
          },
        ],
        functions: [
          {
            name: "run_check_delivery_status",
            start: 500,
            end: 680,
            duration: 180,
          },
        ],
        tts_first_byte: 1180,
        audio_out: 1240,
      },
    },
  ],
  failure_reason: null,
};

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.stubEnv("RUNTIME_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv("ANTHROPIC_API_KEY", ""); // the summary runs on Sarvam
  vi.stubEnv("SARVAM_API_KEY", "test-key");
  vi.stubEnv("BUILDER_MODEL", "");
  fetchMock = vi.fn(async (url: string) => {
    if (url !== SARVAM) throw new Error(`unexpected request to ${url}`);
    return Response.json({
      choices: [
        {
          finish_reason: "stop",
          message: {
            content: JSON.stringify({
              summary: "Asked where their cylinder was; it's out for delivery.",
            }),
          },
        },
      ],
    });
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("call history", () => {
  test("a call's start and end make one record in the session's workspace, which only it can see", async () => {
    const { scope, agentId, session } = await callSession();

    const first = await startCall(session, { mode: "voice" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    // The same session again (a reconnect): still one call, and its first start, so its time limit holds.
    expect(await startCall(session, { mode: "voice" })).toEqual(first);
    expect(first).toBeInstanceOf(Date);
    expect(await listCalls(scope)).toMatchObject([
      { id: session.sid, status: "in_progress", user: "Asha", version: 1 },
    ]);

    expect(CallEnd.parse(END)).toEqual(END); // the route's check keeps every event, new kinds too
    expect(await endCall(session, END)).toBe(true);
    expect(await endCall(session, END)).toBe(false); // ended once

    const call = await getCall(scope, session.sid);
    expect(call).toMatchObject({
      agentId,
      channel: "browser",
      mode: "voice",
      status: "ended",
      outcome: "ended",
      language: "te-IN",
      collected: { phone: "98480 12345" },
      events: EVENTS,
      latency: END.latency,
      failureReason: null,
    });
    expect(call!.endedAt).toBeInstanceOf(Date);
    expect(callResult(call!)).toBe("Ended by the agent");

    expect(await listCalls(scope, { agent: agentId })).toHaveLength(1);
    expect(await listCalls(scope, { agent: randomUUID() })).toEqual([]);
    const stranger = await callSession();
    expect(await listCalls(stranger.scope)).toEqual([]);
    expect(await getCall(stranger.scope, session.sid)).toBeUndefined();
    // A session can't write into another workspace's call.
    expect(
      await startCall(
        { ...stranger.session, sid: session.sid },
        { mode: "text" },
      ),
    ).toBeUndefined(); // nor learn when it started
    expect(await endCall({ ...stranger.session, sid: session.sid }, END)).toBe(
      false,
    );
    expect((await getCall(scope, session.sid))?.mode).toBe("voice");
  });

  test("a summary is written when the design asks for one and the caller said something", async () => {
    const { scope, session } = await callSession();
    await startCall(session, { mode: "text" });
    await endCall(session, END);

    await summarize(session);

    expect((await getCall(scope, session.sid))?.summary).toBe(
      "Asked where their cylinder was; it's out for delivery.",
    );
    const prompt: string = JSON.parse(
      fetchMock.mock.calls[0]![1].body,
    ).messages.at(-1).content;
    expect(prompt).toContain("Save a short summary and the outcome.");
    expect(prompt).toContain("Caller: Where is my cylinder?");

    // No model call without a summary step in the design, or when the caller never spoke.
    fetchMock.mockClear();
    const plain = await callSession({ ...gasSpec(), post_call_actions: [] });
    await startCall(plain.session, { mode: "text" });
    await endCall(plain.session, END);
    await summarize(plain.session);
    const silent = await callSession();
    await startCall(silent.session, { mode: "text" });
    await endCall(silent.session, {
      ...END,
      events: EVENTS.filter((e) => e.type !== "heard"),
    });
    await summarize(silent.session);
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await getCall(plain.scope, plain.session.sid))?.summary).toBeNull();
  });

  test("how a call went, in words", () => {
    const at = new Date();
    const result = (
      status: "in_progress" | "ended" | "failed",
      outcome: "ended" | "handoff" | "time_limit" | null,
      startedAt = at,
    ) => callResult({ status, outcome, startedAt });
    expect(result("ended", "handoff")).toBe("Handed to a person");
    expect(result("ended", "time_limit")).toBe("Reached its time limit");
    expect(result("ended", null)).toBe("Caller left");
    expect(result("failed", null)).toBe("Failed");
    expect(result("in_progress", null)).toBe("In progress");
    const closed = (failureReason: string) =>
      callResult({
        status: "ended",
        outcome: null,
        startedAt: at,
        failureReason,
      });
    expect(closed("Connection lost")).toBe(
      "Connection lost: saved up to where it dropped",
    );
    expect(closed("Didn't connect")).toBe("Didn't connect");
  });

  test("a call ended by its time limit keeps that reason, its handoff summary and events, and filters by it", async () => {
    const { scope, session } = await callSession();
    await startCall(session, { mode: "voice" });
    const summary = {
      team: "the duty manager",
      reason: "Gas leak",
      language: "Telugu",
      collected: { phone: "98480 12345" },
      steps: ["Complaint"],
      tools: [],
      caller_said: ["I smell gas"],
    };
    const events = [
      ...EVENTS.filter((e) => e.type !== "ended"),
      { type: "handoff_requested", reason: "Gas leak", summary },
      { type: "handoff_failed", reason: "No phone line is connected." },
      { type: "time_warning", seconds_left: 60 },
      { type: "ended", outcome: "time_limit" },
    ];
    const end = { ...END, outcome: "time_limit" as const, events };
    expect(await endCall(session, CallEnd.parse(end))).toBe(true);
    const call = await getCall(scope, session.sid);
    expect(call).toMatchObject({ outcome: "time_limit", events });
    expect(callResult(call!)).toBe("Reached its time limit");
    expect(
      (await listCalls(scope, { outcome: "time_limit" })).map((c) => c.id),
    ).toEqual([session.sid]);
    expect(await listCalls(scope, { outcome: "ended" })).toEqual([]);
    expect(CallEnd.safeParse({ ...END, outcome: "hung_up" }).success).toBe(
      false,
    );
  });

  test("the runtime's route refuses a request without the call's session token", async () => {
    const request = (method: string) =>
      new NextRequest("http://localhost:3000/api/runtime/call", {
        method,
        headers: { authorization: "Bearer forged.token" },
        body: JSON.stringify({ mode: "voice" }),
      });
    expect((await POST(request("POST"))).status).toBe(401);
    expect((await PATCH(request("PATCH"))).status).toBe(401);
  });

  describe("transcripts survive abrupt endings", () => {
    const progress = (n: number) => ({
      language: "te-IN",
      collected: { phone: "1" },
      events: EVENTS.slice(0, n),
    });
    const ago = (ms: number) => new Date(Date.now() - ms);
    const backdate = (scope: OrgScope, id: string, ms: number) =>
      withOrg(scope.organizationId, (tx) =>
        tx
          .update(calls)
          .set({ startedAt: ago(ms) })
          .where(eq(calls.id, id)),
      );

    test("progress replaces the last save while in progress, never touches status, and the end report wins", async () => {
      const { scope, session } = await callSession();
      expect(await saveProgress(session, progress(3))).toBe(false); // no row yet
      await startCall(session, { mode: "voice" });
      expect(await saveProgress(session, progress(3))).toBe(true);
      expect(await saveProgress(session, progress(5))).toBe(true); // replaces
      let call = await getCall(scope, session.sid);
      expect(call).toMatchObject({
        status: "in_progress",
        outcome: null,
        endedAt: null,
        events: EVENTS.slice(0, 5),
        language: "te-IN",
      });
      expect(await endCall(session, END)).toBe(true); // a progress save isn't an end report
      call = await getCall(scope, session.sid);
      expect(call).toMatchObject({ status: "ended", events: EVENTS });
      expect(await saveProgress(session, progress(1))).toBe(false); // too late
      expect((await getCall(scope, session.sid))!.events).toEqual(EVENTS);
    });

    test("the route checks the body and the session", async () => {
      const { session } = await callSession();
      await startCall(session, { mode: "voice" });
      const put = (body: unknown, token = true) =>
        PUT(
          new NextRequest("http://localhost/api/runtime/call", {
            method: "PUT",
            body: JSON.stringify(body),
            headers: token
              ? { authorization: `Bearer ${createSessionToken(session)}` }
              : {},
          }),
        );
      expect((await put(progress(2), false)).status).toBe(401);
      expect((await put({ events: "x" })).status).toBe(400);
      expect((await put(progress(2))).status).toBe(200);
      await endCall(session, END);
      expect((await put(progress(2))).status).toBe(409);
    });

    test("a call lost mid-way is closed as Connection lost with its saved transcript", async () => {
      const { scope, session } = await callSession();
      await startCall(session, { mode: "voice" });
      await saveProgress(session, progress(4));
      await backdate(scope, session.sid, 10 * 60 * 1000);
      const [early] = await listCalls(scope);
      expect(early!.status).toBe("in_progress"); // within its limit
      await backdate(scope, session.sid, 24 * 60 * 60 * 1000);
      const [lost] = await listCalls(scope);
      expect(lost).toMatchObject({ status: "ended", outcome: null });
      expect(callResult(lost!)).toBe(
        "Connection lost: saved up to where it dropped",
      );
      expect((await getCall(scope, session.sid))!.events).toEqual(
        EVENTS.slice(0, 4),
      );
    });

    test("a call that never connected closes as Didn't connect after a few minutes", async () => {
      const { scope, session } = await callSession();
      await startCall(session, { mode: "voice" });
      await backdate(scope, session.sid, 2 * 60 * 1000);
      expect((await listCalls(scope))[0]!.status).toBe("in_progress");
      await backdate(scope, session.sid, 6 * 60 * 1000);
      const call = await getCall(scope, session.sid);
      expect(call).toMatchObject({ status: "ended", outcome: null });
      expect(callResult(call!)).toBe("Didn't connect");
    });

    test("a call with a transcript is not called never-connected", async () => {
      const { scope, session } = await callSession();
      await startCall(session, { mode: "voice" });
      await saveProgress(session, progress(2));
      await backdate(scope, session.sid, 6 * 60 * 1000);
      expect((await getCall(scope, session.sid))!.status).toBe("in_progress");
    });
  });
});

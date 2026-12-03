import { randomBytes, randomUUID } from "node:crypto";

import { eq, ne, sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { POST as reportStart } from "@/app/api/runtime/call/route";
import { POST as runtimeHangup } from "@/app/api/runtime/telephony/hangup/route";
import {
  GET as transferGet,
  POST as transferPost,
} from "@/app/api/runtime/telephony/transfer/route";
import { POST as answer } from "@/app/api/telephony/vobiz/answer/route";
import { POST as hangup } from "@/app/api/telephony/vobiz/hangup/route";
import { POST as transferAleg } from "@/app/api/telephony/vobiz/transfer/route";
import { POST as transferResult } from "@/app/api/telephony/vobiz/transfer-result/route";
import { db } from "@/db";
import { agents, agentVersions, auditLogs, calls, users } from "@/db/schema";
import { publicBaseUrl, runtimePublicWsUrl } from "@/env";
import { createAgent } from "@/server/agents/agents";
import {
  approveAgent,
  PHONE_AGENT_MANAGERS_ONLY,
  phoneAgentProblem,
} from "@/server/agents/approval";
import { activateAgent, deployVersion } from "@/server/agents/deployments";
import { endCall, startCall } from "@/server/calls/calls";
import { startingOrganization } from "@/server/organizations";
import { overLimit } from "@/server/rate-limit";
import { runtimeSession } from "@/server/runtime/http";
import { createSessionToken, readSessionToken } from "@/server/runtime/session";
import { STALE_CALL_MS } from "@/server/telephony/call-minutes";
import {
  callbackOf,
  callbackUrl,
  outboundProblem,
  placeCall,
} from "@/server/telephony/outbound";
import {
  addPhoneNumber,
  agentPhoneNumbers,
  assignPhoneNumber,
  connectVobiz,
  getPhoneLine,
} from "@/server/telephony/telephony";
import { signCallback } from "@/server/telephony/vobiz";
import { type OrgScope, withOrg } from "@/server/tenancy";

// Telephony stage T3: calls the agent places, handing a call to a person, and the runtime's hang-up. Vobiz is
// simulated: its REST API is a fetch mock and its callbacks are built and signed here; nothing leaves the test.

const BASE = "https://app.example.com";
const ANSWER = `${BASE}/api/telephony/vobiz/answer`;
const HANGUP = `${BASE}/api/telephony/vobiz/hangup`;
const TRANSFER = `${BASE}/api/telephony/vobiz/transfer`;
const TRANSFER_RESULT = "/api/telephony/vobiz/transfer-result";
const RESULT_URL = `${BASE}${TRANSFER_RESULT}`;
const TOKEN = "vobiz-test-token-0123456789abcdef";
const PERSON = "+919848012345";
const TEAM_NUMBER = "+91 80 4000 1111";
const HANGUP_BODY =
  '<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>';
const HANDOFF = {
  enabled: true,
  team: "billing",
  destination: TEAM_NUMBER,
  hours: [],
  timezone: "Asia/Kolkata",
  max_wait_secs: 30,
  fallback: "message",
  callback_allowed: false,
};

let logs: string[] = [];
let vobiz: ReturnType<
  typeof vi.fn<(url: string, init?: RequestInit) => Promise<Response>>
>;
const vobizAnswers = (status: number) =>
  vobiz.mockImplementation(async () => new Response(null, { status }));

beforeEach(() => {
  vi.stubEnv("PUBLIC_BASE_URL", BASE);
  vi.stubEnv("RUNTIME_PUBLIC_URL", "https://voice.example.com/");
  vi.stubEnv("RUNTIME_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv("CREDENTIALS_KEY", randomBytes(32).toString("base64"));
  vobiz = vi.fn(async () => Response.json({ message: "Call fired" }));
  // Vobiz's numbers API says the account owns every number it's asked about; the rest goes to `vobiz`.
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) =>
      url.includes("/numbers?")
        ? Response.json({
            items: [{ e164: new URL(url).searchParams.get("search") }],
          })
        : vobiz(url, init),
    ),
  );
  logs = [];
  for (const level of ["log", "info", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation((...args) => {
      logs.push(args.map(String).join(" "));
    });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function newScope(role = "owner"): Promise<OrgScope> {
  const [user] = await db
    .insert(users)
    .values({ name: "Asha", email: `${randomUUID()}@example.com` })
    .returning({ id: users.id });
  return { userId: user!.id, ...(await startingOrganization(user!.id)), role };
}

let numberSeq = 0;
const freshNumber = () =>
  `+9180${String(50_000_000 + ++numberSeq).padStart(8, "0")}`;

/** A workspace with a connected Vobiz account and an agent on one of its numbers. */
async function phoneLine({
  online = true,
  maxSeconds,
  handoff = HANDOFF as unknown,
}: { online?: boolean; maxSeconds?: number; handoff?: unknown } = {}) {
  const scope = await newScope();
  expect(
    await connectVobiz(scope, { authId: "MA_TEST01", authToken: TOKEN }),
  ).toEqual({});
  const number = freshNumber();
  expect(await addPhoneNumber(scope, number)).toEqual({});
  const agentId = await createAgent(scope);
  const version = await withOrg(scope.organizationId, async (tx) => {
    const [agent] = await tx
      .select()
      .from(agents)
      .where(eq(agents.id, agentId));
    const spec = {
      handoff,
      ...(maxSeconds && {
        call_limit: { max_seconds: maxSeconds, warn_seconds: 0 },
      }),
    } as never;
    await tx
      .update(agentVersions)
      .set({ spec, approvedBy: scope.userId }) // in use, as an owner approved it
      .where(eq(agentVersions.id, agent!.draftVersionId!));
    await tx
      .update(agents)
      .set({
        status: online ? "ONLINE" : "OFFLINE",
        deployedVersionId: agent!.draftVersionId,
      })
      .where(eq(agents.id, agentId));
    return agent!.draftVersionId!;
  });
  const { numbers } = await getPhoneLine(scope);
  expect(await assignPhoneNumber(scope, agentId, numbers[0]!.id)).toEqual({});
  return { scope, agentId, version, number };
}

const randomNonce = () =>
  String(randomBytes(8).readBigUInt64BE()).padStart(20, "0");

/** Vobiz's POST to `url` (our address with its query), signed over the address without the query. */
function fromVobiz(url: string, fields: Record<string, string>, token = TOKEN) {
  const signed = url.split("?")[0]!;
  return new Request(url.replace(BASE, "http://internal:3000"), {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      ...signCallback(signed, token, randomNonce()),
    },
    body: new URLSearchParams(fields).toString(),
  });
}

const fromRuntime = (
  path: string,
  token: string,
  method = "POST",
  body?: unknown,
) =>
  new NextRequest(`http://localhost:3000${path}`, {
    method,
    headers: { authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const tokenIn = (xml: string) => xml.match(/token=([A-Za-z0-9_.-]+)</)![1]!;
const rowOf = async (scope: OrgScope, id: string) =>
  (
    await withOrg(scope.organizationId, (tx) =>
      tx.select().from(calls).where(eq(calls.id, id)),
    )
  )[0]!;
const startedAgo = (scope: OrgScope, id: string, minutes: number) =>
  withOrg(scope.organizationId, (tx) =>
    tx
      .update(calls)
      .set({ startedAt: new Date(Date.now() - minutes * 60_000) })
      .where(eq(calls.id, id)),
  );
const vobizCall = (n = 0) => {
  const [url, init] = vobiz.mock.calls[n] as [string, RequestInit];
  return {
    url,
    method: init.method,
    headers: init.headers as Record<string, string>,
    body: init.body ? JSON.parse(init.body as string) : undefined,
  };
};

describe("placing a call", () => {
  test("the call's record comes first, then Vobiz's make-call with our signed answer address", async () => {
    const { scope, agentId, version, number } = await phoneLine({
      maxSeconds: 600,
    });
    let rowsWhenDialed: unknown[] = [];
    vobiz.mockImplementation(async () => {
      rowsWhenDialed = await withOrg(scope.organizationId, (tx) =>
        tx.select().from(calls),
      );
      return Response.json({ message: "Call fired" });
    });

    const result = await placeCall(scope, agentId, {
      to: "+91 98480 12345",
      consent: true,
    });

    expect(result.error).toBeUndefined();
    const id = result.callId!;
    expect(rowsWhenDialed).toHaveLength(1);
    const sent = vobizCall();
    expect(sent.url).toBe(
      "https://api.vobiz.ai/api/v1/Account/MA_TEST01/Call/",
    );
    expect(sent.method).toBe("POST");
    expect(sent.headers).toEqual({
      "X-Auth-ID": "MA_TEST01",
      "X-Auth-Token": TOKEN,
      "Content-Type": "application/json",
    });
    expect(sent.body).toMatchObject({
      from: number,
      to: PERSON,
      answer_method: "POST",
      hangup_method: "POST",
    });
    expect(sent.body).not.toHaveProperty("time_limit"); // a call handed to a person may outlast the agent's limit
    const answerUrl = new URL(sent.body.answer_url);
    expect(`${answerUrl.origin}${answerUrl.pathname}`).toBe(ANSWER);
    expect(callbackOf(answerUrl.searchParams, "answer")).toEqual({
      org: scope.organizationId,
      call: id,
    });
    expect(callbackOf(answerUrl.searchParams, "transfer")).toBeUndefined(); // bound to its purpose
    expect(sent.body.hangup_url.split("?")[0]).toBe(HANGUP);

    expect(await rowOf(scope, id)).toMatchObject({
      channel: "phone",
      direction: "outbound",
      caller: "••••2345",
      callerKey: expect.stringMatching(/^[0-9a-f]{64}$/), // keyed hash, never the number
      status: "in_progress",
      providerCallId: null,
      userId: scope.userId,
      agentId,
      versionId: version,
    });
    const audits = await withOrg(scope.organizationId, (tx) =>
      tx
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.action, "telephony.call_placed")),
    );
    expect(audits).toHaveLength(1);
    expect(audits[0]!.data).toEqual({ agentId, to: "••••2345" });
    const written = JSON.stringify({ audits, logs });
    expect(written).not.toContain("9848012345");
    expect(written).not.toContain(TOKEN);
  });

  test("consent, a real number, a manager, a number and an online agent are required; nothing is dialed", async () => {
    const line = await phoneLine();
    const place = (input: unknown, scope = line.scope) =>
      placeCall(scope, line.agentId, input);

    expect((await place({ to: PERSON })).error).toMatch(/consent/);
    expect((await place({ to: PERSON, consent: false })).error).toMatch(
      /consent/,
    );
    expect((await place({ to: "call me", consent: true })).error).toMatch(
      /country code/,
    );
    expect((await place({ to: line.number, consent: true })).error).toMatch(
      /own number/,
    );
    expect(
      (
        await place(
          { to: PERSON, consent: true },
          { ...line.scope, role: "member" },
        )
      ).error,
    ).toMatch(/owners and admins/);
    vi.stubEnv("RUNTIME_PUBLIC_URL", "");
    expect((await place({ to: PERSON, consent: true })).error).toMatch(
      /RUNTIME_PUBLIC_URL/,
    );
    vi.stubEnv("RUNTIME_PUBLIC_URL", "https://voice.example.com/");
    await withOrg(line.scope.organizationId, (tx) =>
      tx
        .update(agents)
        .set({ status: "OFFLINE" })
        .where(eq(agents.id, line.agentId)),
    );
    expect((await place({ to: PERSON, consent: true })).error).toMatch(
      /online first/,
    );
    await assignPhoneNumber(line.scope, line.agentId, null);
    expect((await place({ to: PERSON, consent: true })).error).toMatch(
      /phone number first/,
    );

    expect(vobiz).not.toHaveBeenCalled();
    expect(
      await withOrg(line.scope.organizationId, (tx) => tx.select().from(calls)),
    ).toEqual([]);
  });

  test("the card's reasons: the role, the settings, the number, the agent", async () => {
    const scope = await newScope();
    const ready = { hasNumber: true, online: true };
    expect(outboundProblem(scope, ready)).toBeUndefined();
    expect(outboundProblem({ ...scope, role: "member" }, ready)).toMatch(
      /owners and admins/,
    );
    expect(outboundProblem(scope, { ...ready, hasNumber: false })).toMatch(
      /phone number first/,
    );
    expect(outboundProblem(scope, { ...ready, online: false })).toMatch(
      /online first/,
    );
    vi.stubEnv("PUBLIC_BASE_URL", "");
    expect(outboundProblem(scope, ready)).toMatch(/PUBLIC_BASE_URL/);
  });

  test("20 calls an hour per person", async () => {
    const { scope, agentId } = await phoneLine();
    for (let i = 0; i < 20; i++)
      expect(await overLimit("telephony.call", scope.userId)).toBeUndefined();
    expect(
      (await placeCall(scope, agentId, { to: PERSON, consent: true })).error,
    ).toMatch(/Try again in/);
    expect(vobiz).not.toHaveBeenCalled();
  });

  test("a call Vobiz refuses fails with a plain reason, without the token", async () => {
    const { scope, agentId } = await phoneLine();
    vobizAnswers(401);
    const refused = await placeCall(scope, agentId, {
      to: PERSON,
      consent: true,
    });
    expect(refused.error).toMatch(
      /didn't accept the workspace's account details/,
    );
    const [row] = await withOrg(scope.organizationId, (tx) =>
      tx.select().from(calls),
    );
    expect(row).toMatchObject({
      status: "failed",
      failureReason: refused.error,
    });
    expect(row!.endedAt).not.toBeNull();

    vobiz.mockRejectedValue(new TypeError("fetch failed"));
    expect(
      (await placeCall(scope, agentId, { to: PERSON, consent: true })).error,
    ).toMatch(/didn't confirm the call/);
    const [waiting] = await withOrg(scope.organizationId, (tx) =>
      tx.select().from(calls).where(ne(calls.id, row!.id)),
    );
    expect(waiting).toMatchObject({
      status: "in_progress", // it may still ring
      endedAt: null,
      failureReason: null,
    });
    vobizAnswers(402);
    expect(
      (await placeCall(scope, agentId, { to: PERSON, consent: true })).error,
    ).toMatch(/balance is too low/);

    const audits = await withOrg(scope.organizationId, (tx) =>
      tx
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.action, "telephony.call_placed")),
    );
    expect(audits).toEqual([]); // nothing Vobiz confirmed
    expect(JSON.stringify({ refused, logs })).not.toContain(TOKEN);
  });

  test.each([
    [400, /couldn't place the call \(error 400\)/],
    [402, /balance is too low/],
    [429, /Vobiz is busy/],
  ])("a %i refusal fails the call with its reason", async (status, reason) => {
    const { scope, agentId } = await phoneLine();
    vobizAnswers(status);
    const { error } = await placeCall(scope, agentId, {
      to: PERSON,
      consent: true,
    });
    expect(error).toMatch(reason);
    const rows = await withOrg(scope.organizationId, (tx) =>
      tx.select().from(calls),
    );
    expect(rows).toMatchObject([{ status: "failed", failureReason: error }]);
    expect(vobiz).toHaveBeenCalledTimes(1);
  });

  test.each(["answered", "connected", "already over"])(
    "a refusal of a call that's %s never fails it, and says it may still ring",
    async (stage) => {
      const { scope, agentId } = await phoneLine();
      const CallUUID = randomUUID();
      vobiz.mockImplementation(async () => {
        const { answer_url, hangup_url } = vobizCall().body;
        const xml = await (
          await answer(fromVobiz(answer_url, { CallUUID }))
        ).text();
        const session = readSessionToken(tokenIn(xml))!;
        if (stage !== "answered")
          await startCall(session, { mode: "voice", channel: "phone" });
        if (stage === "already over")
          await hangup(fromVobiz(hangup_url, { CallUUID }));
        return new Response(null, { status: 400 });
      });

      const result = await placeCall(scope, agentId, {
        to: PERSON,
        consent: true,
      });

      expect(result).toEqual({
        error: expect.stringMatching(
          /didn't confirm the call.*may still ring.*check Calls/i,
        ),
      });
      const rows = await withOrg(scope.organizationId, (tx) =>
        tx.select().from(calls),
      );
      expect(rows).toMatchObject([
        {
          status: stage === "already over" ? "ended" : "in_progress",
          providerCallId: CallUUID,
          failureReason: null,
        },
      ]);
      expect(vobiz).toHaveBeenCalledTimes(1);
      const audits = await withOrg(scope.organizationId, (tx) =>
        tx
          .select()
          .from(auditLogs)
          .where(eq(auditLogs.action, "telephony.call_placed")),
      );
      expect(audits).toEqual([]);
    },
  );

  test("an unconfirmed call nobody answers is closed by a later call, and its late answer is hung up on", async () => {
    const { scope, agentId } = await phoneLine();
    const place = () =>
      placeCall(scope, agentId, { to: PERSON, consent: true });
    vobizAnswers(503);
    expect((await place()).error).toMatch(/didn't confirm the call/);
    const [first] = await withOrg(scope.organizationId, (tx) =>
      tx.select().from(calls),
    );
    await startedAgo(scope, first!.id, 16);

    vobizAnswers(201);
    expect(await place()).toHaveProperty("callId");

    const closed = await rowOf(scope, first!.id);
    expect(closed).toMatchObject({
      status: "failed",
      endedAt: expect.any(Date),
      failureReason: expect.stringContaining("No connection or hang-up"),
    });
    const late = await answer(
      fromVobiz(vobizCall(0).body.answer_url, { CallUUID: randomUUID() }),
    );
    expect(await late.text()).toBe(HANGUP_BODY);
    expect(await rowOf(scope, first!.id)).toEqual(closed);
  });
});

describe("calls with no connection recorded, on the workspace's own account", () => {
  const ring = async (number: string, CallUUID = randomUUID()) =>
    (
      await answer(
        fromVobiz(ANSWER, {
          CallUUID,
          From: PERSON,
          To: number,
          Direction: "inbound",
        }),
      )
    ).text();

  /** A call of the line's agent still in progress, started `minutes` ago. */
  async function stuck(
    line: Awaited<ReturnType<typeof phoneLine>>,
    minutes: number,
    values: Partial<typeof calls.$inferInsert> = {},
  ) {
    const id = randomUUID();
    await withOrg(line.scope.organizationId, (tx) =>
      tx.insert(calls).values({
        id,
        organizationId: line.scope.organizationId,
        agentId: line.agentId,
        versionId: line.version,
        channel: "phone",
        direction: "inbound",
        mode: "voice",
        providerCallId: randomUUID(),
        ...values,
      }),
    );
    await startedAgo(line.scope, id, minutes);
    return id;
  }

  const UNANSWERED = { direction: "outbound", providerCallId: null } as const;
  const ANSWERED = { direction: "outbound" } as const; // placed, with its CallUUID

  test.each(["incoming", "placed"])(
    "the next %s call closes unanswered calls after 15 minutes, incoming and answered ones after 4 hours 15",
    async (next) => {
      const line = await phoneLine();
      const other = await phoneLine();
      const closes = [
        await stuck(line, 15.1, UNANSWERED),
        await stuck(line, 255.1),
        await stuck(line, 255.1, ANSWERED),
      ];
      const keeps = [
        await stuck(line, 14, UNANSWERED),
        await stuck(line, 256, { connectedAt: new Date() }),
        await stuck(line, 256, { ...ANSWERED, connectedAt: new Date() }),
        await stuck(line, 256, {
          channel: "browser",
          direction: null,
          providerCallId: null,
        }),
      ];
      for (const minutes of [16, 60, 254.5])
        keeps.push(
          await stuck(line, minutes),
          await stuck(line, minutes, ANSWERED),
        );
      const others = [
        await stuck(other, 256),
        await stuck(other, 256, UNANSWERED),
      ];

      if (next === "incoming")
        expect(await ring(line.number)).toContain("<Stream");
      else
        expect(
          await placeCall(line.scope, line.agentId, {
            to: PERSON,
            consent: true,
          }),
        ).toHaveProperty("callId");

      for (const id of closes)
        expect(await rowOf(line.scope, id)).toMatchObject({
          status: "failed",
          endedAt: expect.any(Date),
          failureReason: expect.stringContaining("No connection or hang-up"),
        });
      for (const id of keeps)
        expect(await rowOf(line.scope, id)).toMatchObject({
          status: "in_progress",
          endedAt: null,
          failureReason: null,
        });
      for (const id of others)
        expect((await rowOf(other.scope, id)).status).toBe("in_progress");
    },
  );

  test("closing is kept when the agent is offline and the next call is refused", async () => {
    const line = await phoneLine({ online: false });
    const first = await stuck(line, 16, UNANSWERED);
    expect(await ring(line.number)).toBe(HANGUP_BODY);
    expect((await rowOf(line.scope, first)).status).toBe("failed");

    const second = await stuck(line, 256);
    expect(
      (
        await placeCall(line.scope, line.agentId, {
          to: PERSON,
          consent: true,
        })
      ).error,
    ).toMatch(/online first/);
    expect((await rowOf(line.scope, second)).status).toBe("failed");
  });

  test("a call that connects just before the next one starts isn't closed", async () => {
    const line = await phoneLine();
    const uuid = randomUUID();
    const token = tokenIn(await ring(line.number, uuid));
    const session = readSessionToken(token)!;
    await startedAgo(line.scope, session.sid, 256);
    const connected = await reportStart(
      fromRuntime("/api/runtime/call", token, "POST", {
        mode: "voice",
        channel: "phone",
      }),
    );
    expect(connected.status).toBe(200);
    expect(await ring(line.number)).toContain("<Stream");
    expect(await rowOf(line.scope, session.sid)).toMatchObject({
      status: "in_progress",
      connectedAt: expect.any(Date),
    });
  });

  test.each(["incoming", "placed"])(
    "a live %s call whose start report was lost keeps its tools and transfers when another call starts",
    async (kind) => {
      const line = await phoneLine();
      const CallUUID = randomUUID();
      let xml = "";
      if (kind === "incoming") xml = await ring(line.number, CallUUID);
      else {
        await placeCall(line.scope, line.agentId, {
          to: PERSON,
          consent: true,
        });
        const { answer_url } = vobizCall().body;
        xml = await (await answer(fromVobiz(answer_url, { CallUUID }))).text();
      }
      const token = tokenIn(xml);
      const id = readSessionToken(token)!.sid;
      await startedAgo(line.scope, id, 20);
      expect(await ring(line.number)).toContain("<Stream"); // another call

      const tool = fromRuntime("/api/runtime/tools/x/execute", token);
      expect(await runtimeSession(tool)).toBeDefined();
      const transfer = await transferPost(
        fromRuntime("/api/runtime/telephony/transfer", token, "POST", {
          destination: "x",
          reason: "x",
        }),
      );
      expect(await transfer.json()).toEqual({ state: "dialing" });
      await hangup(fromVobiz(HANGUP, { CallUUID, To: line.number }));
      expect(await rowOf(line.scope, id)).toMatchObject({
        status: "ended",
        connectedAt: null,
        failureReason: null,
      });
    },
  );

  test("answered at the 10-minute limit, a placed call's token, and a retry's, expire before it can be closed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] }); // the clock stands still
    const line = await phoneLine();
    const { callId } = await placeCall(line.scope, line.agentId, {
      to: PERSON,
      consent: true,
    });
    const { answer_url } = vobizCall().body;
    await startedAgo(line.scope, callId!, 10);
    const { startedAt } = await rowOf(line.scope, callId!);
    const CallUUID = randomUUID();
    for (let i = 0; i < 2; i++) {
      const xml = await answer(fromVobiz(answer_url, { CallUUID }));
      const { exp } = readSessionToken(tokenIn(await xml.text()))!;
      expect(exp * 1000).toBeLessThanOrEqual(
        startedAt.getTime() + STALE_CALL_MS,
      );
    }
  });

  test("an answered placed call can still connect until it's closed after 4 hours 15 minutes; then its connection is refused", async () => {
    const line = await phoneLine();
    const place = () =>
      placeCall(line.scope, line.agentId, { to: PERSON, consent: true });
    const start = (token: string) =>
      reportStart(
        fromRuntime("/api/runtime/call", token, "POST", {
          mode: "voice",
          channel: "phone",
        }),
      );
    for (const [minutes, status] of [
      [16, 200],
      [254.5, 200],
      [256, 401],
    ] as const) {
      const { callId } = await place();
      const { answer_url } = vobizCall(vobiz.mock.calls.length - 1).body;
      await startedAgo(line.scope, callId!, 9.9);
      const CallUUID = randomUUID();
      const token = tokenIn(
        await (await answer(fromVobiz(answer_url, { CallUUID }))).text(),
      );

      await startedAgo(line.scope, callId!, minutes);
      expect(await ring(line.number)).toContain("<Stream"); // the next call
      expect((await start(token)).status).toBe(status);
      expect((await rowOf(line.scope, callId!)).connectedAt).toEqual(
        status === 200 ? expect.any(Date) : null,
      );
      if (status === 401) {
        const again = await answer(fromVobiz(answer_url, { CallUUID }));
        expect(await again.text()).toBe(HANGUP_BODY);
      }
    }
  });

  test("Vobiz asking again about an incoming call is still answered after 10 minutes", async () => {
    const line = await phoneLine();
    const uuid = randomUUID();
    const { sid } = readSessionToken(tokenIn(await ring(line.number, uuid)))!;
    for (const minutes of [9, 11, 60]) {
      await startedAgo(line.scope, sid, minutes);
      const again = tokenIn(await ring(line.number, uuid));
      expect(readSessionToken(again)!.sid).toBe(sid);
    }
  });
});

describe("answering a call the agent placed", () => {
  async function placed(options = {}) {
    const line = await phoneLine(options);
    const { callId } = await placeCall(line.scope, line.agentId, {
      to: PERSON,
      consent: true,
    });
    const { answer_url, hangup_url } = vobizCall(
      vobiz.mock.calls.length - 1,
    ).body;
    const fields = (uuid = randomUUID()) => ({
      CallUUID: uuid,
      From: line.number,
      To: PERSON, // the person's number: nothing is routed by it
      Direction: "outbound",
      CallStatus: "in-progress",
    });
    return {
      ...line,
      id: callId!,
      answerUrl: answer_url as string,
      hangupUrl: hangup_url as string,
      fields,
    };
  }

  test("a signed answer streams the call to the runtime with a phone session for it, once", async () => {
    const { scope, agentId, version, id, answerUrl, fields } = await placed();
    const vobizFields = fields();

    const response = await answer(fromVobiz(answerUrl, vobizFields));

    const body = await response.text();
    expect(body).toMatch(
      /^<\?xml version="1.0" encoding="UTF-8"\?><Response><Stream bidirectional="true" keepCallAlive="true" contentType="audio\/x-l16;rate=16000">wss:\/\/voice\.example\.com\/vobiz\/ws\?token=/,
    );
    expect(readSessionToken(tokenIn(body))).toMatchObject({
      sid: id,
      call: id,
      org: scope.organizationId,
      user: scope.userId,
      agent: agentId,
      version,
      channel: "phone",
    });
    expect((await rowOf(scope, id)).providerCallId).toBe(vobizFields.CallUUID);

    // Another CallUUID for the same call: the call is already answered.
    expect(await (await answer(fromVobiz(answerUrl, fields()))).text()).toBe(
      HANGUP_BODY,
    );
    // Vobiz asking again (a new nonce) before the runtime connects: answered again, for the same call.
    const again = await (
      await answer(fromVobiz(answerUrl, vobizFields))
    ).text();
    const retried = readSessionToken(tokenIn(again))!;
    expect(retried.sid).toBe(id);
    expect(
      await startCall(retried, { mode: "voice", channel: "phone" }),
    ).toBeDefined(); // the runtime connects
    expect(await (await answer(fromVobiz(answerUrl, vobizFields))).text()).toBe(
      HANGUP_BODY,
    );
    expect((await rowOf(scope, id)).providerCallId).toBe(vobizFields.CallUUID);
    expect(logs.join("\n")).not.toContain("9848012345");
  });

  test("a tampered query, a wrong Vobiz signature or a query signed for something else is refused", async () => {
    const { scope, id, answerUrl, fields } = await placed();
    const refused = async (request: Request) => {
      const response = await answer(request);
      expect(response.status).toBe(403);
      expect(await response.text()).toBe("");
    };
    const url = new URL(answerUrl);
    const other = new URL(answerUrl);
    other.searchParams.set("call", randomUUID());
    await refused(fromVobiz(other.toString(), fields()));
    const forged = new URL(answerUrl);
    forged.searchParams.set("sig", "x".repeat(43));
    await refused(fromVobiz(forged.toString(), fields()));
    await refused(fromVobiz(answerUrl, fields(), "another-token"));
    await refused(
      fromVobiz(
        callbackUrl(
          "/api/telephony/vobiz/answer",
          "transfer",
          scope.organizationId,
          id,
        ),
        fields(),
      ),
    );
    url.searchParams.delete("sig");
    await refused(fromVobiz(url.toString(), fields()));
    expect((await rowOf(scope, id)).providerCallId).toBeNull();
  });

  test("another workspace's query, an unknown call or a late answer hangs up", async () => {
    const { scope, id, answerUrl, fields } = await placed();
    const other = await phoneLine();
    // Signed by us for the other workspace, with this call's id: that workspace has no such call.
    expect(
      await (
        await answer(
          fromVobiz(
            callbackUrl(
              "/api/telephony/vobiz/answer",
              "answer",
              other.scope.organizationId,
              id,
            ),
            fields(),
          ),
        )
      ).text(),
    ).toBe(HANGUP_BODY);
    expect(
      await (
        await answer(
          fromVobiz(
            callbackUrl(
              "/api/telephony/vobiz/answer",
              "answer",
              scope.organizationId,
              randomUUID(),
            ),
            fields(),
          ),
        )
      ).text(),
    ).toBe(HANGUP_BODY);

    await withOrg(scope.organizationId, (tx) =>
      tx
        .update(calls)
        .set({ startedAt: sql`now() - interval '11 minutes'` })
        .where(eq(calls.id, id)),
    );
    expect(await (await answer(fromVobiz(answerUrl, fields()))).text()).toBe(
      HANGUP_BODY,
    );
    expect(await rowOf(scope, id)).toMatchObject({
      status: "failed",
      providerCallId: null,
    });
  });

  test("Vobiz's hangup fails a call no one answered, and ends an answered one", async () => {
    const first = await placed();
    expect(
      (
        await hangup(
          fromVobiz(first.hangupUrl, { CallUUID: randomUUID(), Duration: "0" }),
        )
      ).status,
    ).toBe(200);
    expect(await rowOf(first.scope, first.id)).toMatchObject({
      status: "failed",
      failureReason: "No one answered the call.",
    });

    const second = await placed();
    const fields = second.fields();
    const xml = await answer(fromVobiz(second.answerUrl, fields));
    await startCall(readSessionToken(tokenIn(await xml.text()))!, {
      mode: "voice",
      channel: "phone",
    }); // without a connection, its end is our own clock
    await hangup(
      fromVobiz(second.hangupUrl, {
        CallUUID: fields.CallUUID,
        Duration: "42",
      }),
    );
    const row = await rowOf(second.scope, second.id);
    expect(row.status).toBe("ended");
    expect(Math.abs(row.endedAt!.getTime() - Date.now())).toBeLessThan(60_000); // our clock, not Duration
    expect(
      (await hangup(fromVobiz(second.hangupUrl, fields, "another-token")))
        .status,
    ).toBe(403);
  });
});

describe("handing a call to a person", () => {
  /** An incoming call answered by the agent: its session token and CallUUID. */
  async function live(options = {}) {
    const line = await phoneLine(options);
    const uuid = randomUUID();
    const body = await (
      await answer(
        fromVobiz(ANSWER, {
          CallUUID: uuid,
          From: PERSON,
          To: line.number,
          Direction: "inbound",
        }),
      )
    ).text();
    const token = tokenIn(body);
    return { ...line, uuid, token, id: readSessionToken(token)!.sid };
  }
  const start = (token: string) =>
    transferPost(
      fromRuntime("/api/runtime/telephony/transfer", token, "POST", {
        destination: "+15550000000", // never used: the spec's number is
        reason: "billing question",
      }),
    );
  const state = async (token: string) =>
    (
      await transferGet(
        fromRuntime("/api/runtime/telephony/transfer", token, "GET"),
      )
    ).json();
  const FIRST_REPORT = {
    status: "ended" as const,
    language: "en-IN",
    outcome: "handoff" as const,
    collected: { name: "Ravi" },
    events: [
      { type: "heard", text: "a person please" },
      { type: "handoff_requested", reason: "billing question", summary: {} },
    ],
    latency: [],
    failure_reason: null,
  };

  test("the runtime starts it: Vobiz moves the caller's leg to our signed transfer address, once", async () => {
    const { scope, token, uuid, id } = await live();

    const response = await start(token);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ state: "dialing" });
    const sent = vobizCall();
    expect(sent.url).toBe(
      `https://api.vobiz.ai/api/v1/Account/MA_TEST01/Call/${uuid}/`,
    );
    expect(sent.method).toBe("POST");
    expect(sent.headers["X-Auth-Token"]).toBe(TOKEN);
    expect(sent.body).toMatchObject({ legs: "aleg", aleg_method: "POST" });
    const aleg = new URL(sent.body.aleg_url);
    expect(`${aleg.origin}${aleg.pathname}`).toBe(TRANSFER);
    expect(callbackOf(aleg.searchParams, "transfer")).toEqual({
      org: scope.organizationId,
      call: id,
    });
    expect((await rowOf(scope, id)).transfer).toMatchObject({
      state: "dialing",
      destination: "••••1111", // masked
      team: "billing",
    });
    expect(await state(token)).toEqual({ state: "dialing" });

    expect(await (await start(token)).json()).toEqual({ state: "dialing" }); // asked again: not dialed again
    expect(vobiz).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(logs)).not.toContain("40001111");
  });

  test("the transfer address dials the spec's hand-off number from the agent's number", async () => {
    const { scope, token, number, id } = await live();
    await start(token);
    const alegUrl = vobizCall().body.aleg_url as string;

    const body = await (
      await transferAleg(fromVobiz(alegUrl, { CallUUID: "x" }))
    ).text();

    const result = callbackUrl(
      "/api/telephony/vobiz/transfer-result",
      "transfer-result",
      scope.organizationId,
      id,
    ).replaceAll("&", "&amp;");
    expect(body).toBe(
      `<?xml version="1.0" encoding="UTF-8"?><Response><Dial callerId="${number}" timeout="30" timeLimit="3600" action="${result}" method="POST" redirect="true" callbackUrl="${result}" callbackMethod="POST"><Number>+918040001111</Number></Dial></Response>`,
    );
    expect(body).not.toContain("15550000000");
    expect(
      (await transferAleg(fromVobiz(alegUrl, {}, "another-token"))).status,
    ).toBe(403);
    const answerSigned = callbackUrl(
      "/api/telephony/vobiz/transfer",
      "answer",
      scope.organizationId,
      id,
    );
    expect((await transferAleg(fromVobiz(answerSigned, {}))).status).toBe(403);
  });

  test("it's answered only when Vobiz says the person answered; the outcome is added to the call once", async () => {
    const { scope, token, id } = await live();
    await start(token);
    const session = readSessionToken(token)!;
    expect(await endCall(session, FIRST_REPORT)).toBe(true); // the first session ends as the caller's leg moves
    const result = callbackUrl(
      TRANSFER_RESULT,
      "transfer-result",
      scope.organizationId,
      id,
    );

    await transferResult(fromVobiz(result, { DialAction: "hangup" })); // not an answer
    expect(await state(token)).toEqual({ state: "dialing" });

    const live1 = await transferResult(
      fromVobiz(result, { DialAction: "answer" }),
    );
    expect(live1.status).toBe(200);
    expect(await live1.text()).not.toContain("<Response>");
    await transferResult(fromVobiz(result, { DialAction: "connected" }));
    expect(await state(token)).toEqual({ state: "answered" });

    const over = await transferResult(
      fromVobiz(result, { DialStatus: "completed" }),
    );
    expect(await over.text()).toBe(HANGUP_BODY);
    const row = await rowOf(scope, id);
    expect(row.outcome).toBe("handoff");
    expect(row.events!.map((e) => e.type)).toEqual([
      "heard",
      "handoff_requested",
      "handoff_succeeded",
    ]);
    expect(row.events!.at(-1)).toEqual({
      type: "handoff_succeeded",
      team: "billing",
    });
    expect(row.transfer).toMatchObject({ state: "answered" });
    expect((row.transfer as { ended_at?: string }).ended_at).toBeDefined();
    expect(
      (
        await transferResult(
          fromVobiz(result, { DialStatus: "completed" }, "another-token"),
        )
      ).status,
    ).toBe(403);
  });

  test("a failed Dial sends the caller back to the agent with a resume session; its report is added once", async () => {
    const { scope, token, id, agentId } = await live();
    await start(token);
    const session = readSessionToken(token)!;
    expect(await endCall(session, FIRST_REPORT)).toBe(true);
    const result = callbackUrl(
      TRANSFER_RESULT,
      "transfer-result",
      scope.organizationId,
      id,
    );

    const back = await (
      await transferResult(
        fromVobiz(result, { DialStatus: "busy", DialHangupCause: "USER_BUSY" }),
      )
    ).text();

    expect(back).toMatch(/<Stream bidirectional="true" keepCallAlive="true"/);
    const resumed = readSessionToken(tokenIn(back))!;
    expect(resumed).toMatchObject({
      sid: id,
      call: id,
      org: scope.organizationId,
      agent: agentId,
      channel: "phone",
      resume: "transfer_failed",
    });
    expect(await state(token)).toEqual({
      state: "failed",
      reason: "The team's line was busy.",
    });
    let row = await rowOf(scope, id);
    expect(row.status).toBe("in_progress"); // the call goes on with the agent
    expect(row.events!.map((e) => e.type)).toEqual([
      "heard",
      "handoff_requested",
      "handoff_failed",
    ]);

    // A repeat of the callback never hands out a second token, and adds nothing.
    expect(
      await (
        await transferResult(fromVobiz(result, { DialStatus: "busy" }))
      ).text(),
    ).toBe(HANGUP_BODY);
    expect((await rowOf(scope, id)).events).toHaveLength(3);

    // The resumed session starts (a no-op) and reports its end: added to the first session's report.
    expect(
      await startCall(resumed, { mode: "voice", channel: "phone" }),
    ).toEqual(new Date((row.transfer as { started_at: string }).started_at)); // no connection is known: its time limit counts from the transfer's request, never the placing
    const second = {
      ...FIRST_REPORT,
      outcome: "ended" as const,
      collected: { message: "call me back" },
      events: [
        { type: "said", text: "Sorry, the transfer didn't go through." },
        { type: "ended", outcome: "ended" },
      ],
    };
    expect(await endCall(resumed, second)).toBe(true);
    expect(await endCall(resumed, second)).toBe(false); // once
    row = await rowOf(scope, id);
    expect(row).toMatchObject({
      status: "ended",
      outcome: "ended",
      collected: { name: "Ravi", message: "call me back" },
    });
    expect(row.events!.map((e) => e.type)).toEqual([
      "heard",
      "handoff_requested",
      "handoff_failed",
      "said",
      "ended",
    ]);
  });

  test("a caller who hangs up while the person is dialled isn't sent back to the agent", async () => {
    const { scope, token, id } = await live();
    await start(token);
    const result = callbackUrl(
      TRANSFER_RESULT,
      "transfer-result",
      scope.organizationId,
      id,
    );
    expect(
      await (
        await transferResult(fromVobiz(result, { DialStatus: "cancel" }))
      ).text(),
    ).toBe(HANGUP_BODY);
    expect((await rowOf(scope, id)).transfer).toMatchObject({
      state: "failed",
      reason: "The caller hung up before anyone answered.",
    });
    expect(
      (await rowOf(scope, id)).transfer as { resumed?: boolean },
    ).not.toHaveProperty("resumed");
  });

  test("a transfer that fails before the first session reports is in its report", async () => {
    const { scope, token, id } = await live();
    await start(token);
    const result = callbackUrl(
      TRANSFER_RESULT,
      "transfer-result",
      scope.organizationId,
      id,
    );
    await transferResult(fromVobiz(result, { DialStatus: "no-answer" }));
    expect(await endCall(readSessionToken(token)!, FIRST_REPORT)).toBe(true);
    expect((await rowOf(scope, id)).events!.at(-1)).toEqual({
      type: "handoff_failed",
      reason: "No one from the team answered.",
    });
  });

  test("refused: a forged token, a browser session, another workspace, no hand-off number", async () => {
    const { scope, id, agentId, version } = await live();
    expect((await start("forged.token")).status).toBe(401);
    const browser = createSessionToken({
      sid: randomUUID(),
      org: scope.organizationId,
      user: scope.userId,
      agent: agentId,
      version,
      exp: Math.floor(Date.now() / 1000) + 600,
    });
    expect((await start(browser)).status).toBe(403);
    const other = await live();
    const stranger = createSessionToken({
      sid: id,
      org: other.scope.organizationId,
      user: other.scope.userId,
      agent: other.agentId,
      version: other.version,
      exp: Math.floor(Date.now() / 1000) + 600,
      channel: "phone",
      call: id, // this workspace's call, with the other workspace's token
    });
    expect((await start(stranger)).status).toBe(401); // no such call in its workspace
    expect(
      (
        await transferGet(
          fromRuntime("/api/runtime/telephony/transfer", stranger, "GET"),
        )
      ).status,
    ).toBe(401);

    const noNumber = await live({
      handoff: { ...HANDOFF, destination: "the front desk" },
    });
    const refused = await start(noNumber.token);
    expect(refused.status).toBe(409);
    expect((await refused.json()).error.message).toMatch(/country code/);
    expect(vobiz).not.toHaveBeenCalled();
  });

  test("Vobiz refusing the transfer fails it with a plain reason", async () => {
    const { scope, token, id } = await live();
    vobizAnswers(404);
    expect(await (await start(token)).json()).toEqual({
      state: "failed",
      reason: "The call had already ended.",
    });
    expect((await rowOf(scope, id)).transfer).toMatchObject({
      state: "failed",
    });
  });
});

describe("the runtime's hang-up (C4)", () => {
  async function live() {
    const line = await phoneLine();
    const uuid = randomUUID();
    const body = await (
      await answer(
        fromVobiz(ANSWER, { CallUUID: uuid, From: PERSON, To: line.number }),
      )
    ).text();
    return { ...line, uuid, token: tokenIn(body) };
  }
  const hangUp = (token: string) =>
    runtimeHangup(fromRuntime("/api/runtime/telephony/hangup", token));

  test("hangs the call up on Vobiz with the workspace's account; again is fine", async () => {
    const { token, uuid } = await live();
    vobizAnswers(204);

    const response = await hangUp(token);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, hung_up: true });
    expect(vobizCall()).toEqual({
      url: `https://api.vobiz.ai/api/v1/Account/MA_TEST01/Call/${uuid}/`,
      method: "DELETE",
      headers: {
        "X-Auth-ID": "MA_TEST01",
        "X-Auth-Token": TOKEN,
        "Content-Type": "application/json",
      },
      body: undefined,
    });
    vobizAnswers(404); // already over
    expect(await (await hangUp(token)).json()).toEqual({
      ok: true,
      hung_up: true,
    });
    vobizAnswers(500);
    expect((await hangUp(token)).status).toBe(502);
  });

  test("never hangs up a call being put through to a person; refuses other sessions", async () => {
    const { token } = await live();
    await transferPost(
      fromRuntime("/api/runtime/telephony/transfer", token, "POST", {}),
    );
    vobiz.mockClear();
    expect(await (await hangUp(token)).json()).toEqual({
      ok: true,
      hung_up: false,
    });
    expect(vobiz).not.toHaveBeenCalled();
    expect((await hangUp("forged.token")).status).toBe(401);
  });
});

describe("the runtime's start report", () => {
  test("a channel that isn't the token's is refused", async () => {
    const line = await phoneLine();
    const body = await (
      await answer(
        fromVobiz(ANSWER, {
          CallUUID: randomUUID(),
          From: PERSON,
          To: line.number,
        }),
      )
    ).text();
    const token = tokenIn(body);
    const report = (channel: string) =>
      reportStart(
        fromRuntime("/api/runtime/call", token, "POST", {
          mode: "voice",
          channel,
        }),
      );
    expect((await report("browser")).status).toBe(400);
    const ok = await report("phone");
    expect(ok.status).toBe(200);
    expect((await ok.json()).started_at).not.toBeNull();
  });
});

describe("security review fixes", () => {
  /** An incoming call answered by the agent: its session token, CallUUID and id. */
  async function live(options = {}) {
    const line = await phoneLine(options);
    const uuid = randomUUID();
    const body = await (
      await answer(
        fromVobiz(ANSWER, { CallUUID: uuid, From: PERSON, To: line.number }),
      )
    ).text();
    const token = tokenIn(body);
    return { ...line, uuid, token, id: readSessionToken(token)!.sid };
  }
  const result = (org: string, id: string) =>
    callbackUrl(TRANSFER_RESULT, "transfer-result", org, id);
  const transferState = async (token: string) =>
    transferGet(fromRuntime("/api/runtime/telephony/transfer", token, "GET"));

  test("a phone token works only while its call is in progress (the end report still lands once)", async () => {
    const { scope, token, id, uuid, number } = await live();
    expect((await transferState(token)).status).toBe(404); // accepted: there's just no transfer
    await hangup(
      fromVobiz(HANGUP, {
        CallUUID: uuid,
        To: number,
        From: PERSON,
        Duration: "9",
      }),
    );
    expect((await rowOf(scope, id)).status).toBe("ended");

    expect((await transferState(token)).status).toBe(401);
    expect(
      (await runtimeHangup(fromRuntime("/api/runtime/telephony/hangup", token)))
        .status,
    ).toBe(401);
    const request = fromRuntime("/api/runtime/call", token, "PATCH", {});
    expect(await runtimeSession(request)).toBeUndefined();
    expect(await runtimeSession(request, { reporting: true })).toBeDefined(); // the report after Vobiz's hangup
    const session = readSessionToken(token)!;
    const end = {
      status: "ended" as const,
      language: "en-IN",
      outcome: null,
      collected: {},
      events: [],
      latency: [],
      failure_reason: null,
    };
    expect(await endCall(session, end)).toBe(true);
    expect(await endCall(session, end)).toBe(false); // once
  });

  test("without a call limit every phone token lasts 4 hours and 5 minutes, but only while its call is in progress", async () => {
    vi.useFakeTimers({ toFake: ["Date"] }); // the clock stands still
    const now = Date.now();
    const exp = Math.floor(now / 1000) + 14_700;
    const { scope, agentId, token, id, uuid, number } = await live();
    expect(readSessionToken(token)!.exp).toBe(exp); // incoming

    await placeCall(scope, agentId, { to: PERSON, consent: true });
    const { answer_url } = vobizCall().body;
    const CallUUID = randomUUID();
    for (let i = 0; i < 2; i++) {
      // placed, and its retry
      const xml = await answer(fromVobiz(answer_url, { CallUUID }));
      expect(readSessionToken(tokenIn(await xml.text()))!.exp).toBe(exp);
    }

    await transferPost(
      fromRuntime("/api/runtime/telephony/transfer", token, "POST", {
        destination: "x",
        reason: "x",
      }),
    );
    const back = await transferResult(
      fromVobiz(result(scope.organizationId, id), { DialStatus: "busy" }),
    );
    const resumed = readSessionToken(tokenIn(await back.text()))!;
    expect(resumed).toMatchObject({ resume: "transfer_failed", exp });

    vi.setSystemTime(now + 4 * 60 * 60 * 1000); // Vobiz's longest call
    expect((await transferState(token)).status).toBe(200);
    await hangup(fromVobiz(HANGUP, { CallUUID: uuid, To: number }));
    expect(readSessionToken(token)).toBeDefined(); // not expired, but the call is over
    expect((await transferState(token)).status).toBe(401);
  });

  test("a phone token is refused for a call of another agent, and a phone token must say it's a phone call", async () => {
    const { token } = await live();
    const session = readSessionToken(token)!;
    const otherAgent = createSessionToken({ ...session, agent: randomUUID() });
    expect((await transferState(otherAgent)).status).toBe(401);
    const noCall = createSessionToken({ ...session, call: randomUUID() });
    expect((await transferState(noCall)).status).toBe(401);
    expect(
      (
        await reportStart(
          fromRuntime("/api/runtime/call", token, "POST", { mode: "voice" }),
        )
      ).status,
    ).toBe(400);
  });

  test("a member can't approve, put online or switch the version of an agent with a phone number; an admin can", async () => {
    const { scope, agentId, version } = await phoneLine();
    const member = { ...scope, role: "member" };
    const refused = { error: PHONE_AGENT_MANAGERS_ONLY };
    expect(await approveAgent(member, agentId)).toEqual(refused);
    expect(await activateAgent(member, agentId)).toEqual(refused);
    expect(await deployVersion(member, agentId, version)).toEqual(refused);
    expect(await phoneAgentProblem(member, agentId)).toBe(
      PHONE_AGENT_MANAGERS_ONLY,
    );
    expect((await agentPhoneNumbers(scope, agentId)).inUse).toEqual({
      version: 1,
      transfersTo: "••••1111", // shown beside the number picker
    });
    expect(
      await phoneAgentProblem({ ...scope, role: "admin" }, agentId),
    ).toBeUndefined();
    expect(
      await phoneAgentProblem(member, await createAgent(scope)),
    ).toBeUndefined(); // no number: as before
  });

  test("the person's leg is capped by the agent's call limit", async () => {
    const { token } = await live({ maxSeconds: 900 });
    await transferPost(
      fromRuntime("/api/runtime/telephony/transfer", token, "POST", {}),
    );
    const body = await (
      await transferAleg(fromVobiz(vobizCall().body.aleg_url, {}))
    ).text();
    expect(body).toContain('timeout="30" timeLimit="900"');
  });

  test("the hand-off number must be a phone number other than the agent's own", async () => {
    const line = await phoneLine();
    await withOrg(line.scope.organizationId, (tx) =>
      tx
        .update(agentVersions)
        .set({
          spec: { handoff: { ...HANDOFF, destination: line.number } } as never,
        })
        .where(eq(agentVersions.id, line.version)),
    );
    const body = await (
      await answer(
        fromVobiz(ANSWER, {
          CallUUID: randomUUID(),
          From: PERSON,
          To: line.number,
        }),
      )
    ).text();
    const refused = await transferPost(
      fromRuntime("/api/runtime/telephony/transfer", tokenIn(body), "POST", {}),
    );
    expect(refused.status).toBe(409);
    expect(vobiz).not.toHaveBeenCalled();
  });

  test("a replayed Vobiz callback (the same nonce) is refused on every route", async () => {
    const { scope, token, id } = await live();
    await transferPost(
      fromRuntime("/api/runtime/telephony/transfer", token, "POST", {}),
    );
    const url = result(scope.organizationId, id);
    const headers = {
      "content-type": "application/x-www-form-urlencoded",
      ...signCallback(RESULT_URL, TOKEN, randomNonce()),
    };
    const send = () =>
      transferResult(
        new Request(url.replace(BASE, "http://internal:3000"), {
          method: "POST",
          headers,
          body: "DialAction=answer",
        }),
      );
    expect((await send()).status).toBe(200);
    const replay = await send();
    expect(replay.status).toBe(403);
    expect(await replay.text()).toBe("");
  });

  test("a transfer Vobiz didn't confirm stays dialing until its deadline, then fails and no longer blocks the hang-up", async () => {
    const { scope, token, id, uuid } = await live();
    vobiz.mockRejectedValueOnce(new DOMException("timed out", "TimeoutError"));
    expect(
      await (
        await transferPost(
          fromRuntime("/api/runtime/telephony/transfer", token, "POST", {}),
        )
      ).json(),
    ).toEqual({ state: "dialing" });
    expect(await (await transferState(token)).json()).toEqual({
      state: "dialing",
    });
    expect(
      await (
        await runtimeHangup(fromRuntime("/api/runtime/telephony/hangup", token))
      ).json(),
    ).toEqual({ ok: true, hung_up: false }); // maybe being put through

    await withOrg(scope.organizationId, async (tx) => {
      const [row] = await tx.select().from(calls).where(eq(calls.id, id));
      await tx
        .update(calls)
        .set({
          transfer: {
            ...row!.transfer,
            deadline_at: new Date(Date.now() - 1000).toISOString(),
          },
        })
        .where(eq(calls.id, id));
    });
    expect(await (await transferState(token)).json()).toEqual({
      state: "failed",
      reason: "No one from the team took the call in time.",
    });
    vobiz.mockClear();
    vobizAnswers(204);
    expect(
      await (
        await runtimeHangup(fromRuntime("/api/runtime/telephony/hangup", token))
      ).json(),
    ).toEqual({ ok: true, hung_up: true });
    expect(vobizCall().url).toContain(`/Call/${uuid}/`);
    expect((await rowOf(scope, id)).transfer).toMatchObject({
      state: "failed",
    });
  });

  test("a transfer that can't be dialled sends the caller back to the agent, once", async () => {
    const { scope, token, id, agentId } = await live();
    await transferPost(
      fromRuntime("/api/runtime/telephony/transfer", token, "POST", {}),
    );
    const aleg = vobizCall().body.aleg_url as string;
    await assignPhoneNumber(scope, agentId, null); // the agent's number was taken away meanwhile

    const back = await (await transferAleg(fromVobiz(aleg, {}))).text();
    expect(back).toContain("<Stream");
    expect(readSessionToken(tokenIn(back))).toMatchObject({
      sid: id,
      resume: "transfer_failed",
    });
    expect(await (await transferAleg(fromVobiz(aleg, {}))).text()).toBe(
      HANGUP_BODY,
    ); // no second token
    expect(
      await (
        await transferResult(
          fromVobiz(result(scope.organizationId, id), { DialStatus: "busy" }),
        )
      ).text(),
    ).toBe(HANGUP_BODY);
  });

  test("no resume token once the call has ended", async () => {
    const { scope, token, id, uuid, number } = await live();
    await transferPost(
      fromRuntime("/api/runtime/telephony/transfer", token, "POST", {}),
    );
    await hangup(
      fromVobiz(HANGUP, { CallUUID: uuid, To: number, Duration: "20" }),
    );
    expect(
      await (
        await transferResult(
          fromVobiz(result(scope.organizationId, id), { DialStatus: "busy" }),
        )
      ).text(),
    ).toBe(HANGUP_BODY);
  });

  test("reports keep the sessions' order whichever arrives first; the later session says how the call ended", async () => {
    const { scope, token, id } = await live();
    await transferPost(
      fromRuntime("/api/runtime/telephony/transfer", token, "POST", {}),
    );
    const back = await (
      await transferResult(
        fromVobiz(result(scope.organizationId, id), {
          DialStatus: "no-answer",
        }),
      )
    ).text();
    const resumed = readSessionToken(tokenIn(back))!;
    const report = (
      outcome: "handoff" | "ended",
      events: { type: string; text?: string }[],
    ) => ({
      status: "ended" as const,
      language: "en-IN",
      outcome,
      collected: {},
      events,
      latency: [],
      failure_reason: null,
    });
    // The later session reports first.
    expect(
      await endCall(
        resumed,
        report("ended", [{ type: "said", text: "Sorry." }, { type: "ended" }]),
      ),
    ).toBe(true);
    let row = await rowOf(scope, id);
    expect(row).toMatchObject({ status: "ended", outcome: "ended" });
    // The first session's report arrives late: in front, and it doesn't change how the call ended.
    expect(
      await endCall(
        readSessionToken(token)!,
        report("handoff", [
          { type: "heard", text: "a person" },
          { type: "handoff_requested" },
        ]),
      ),
    ).toBe(true);
    row = await rowOf(scope, id);
    expect(row).toMatchObject({ status: "ended", outcome: "ended" });
    expect(row.events!.map((e) => e.type)).toEqual([
      "heard",
      "handoff_requested",
      "handoff_failed",
      "said",
      "ended",
    ]);
    expect(await endCall(readSessionToken(token)!, report("handoff", []))).toBe(
      false,
    );
  });

  test("while a person is being dialled, the first session's report doesn't end the call", async () => {
    const { scope, token, id } = await live();
    await transferPost(
      fromRuntime("/api/runtime/telephony/transfer", token, "POST", {}),
    );
    expect(
      await endCall(readSessionToken(token)!, {
        status: "ended",
        language: "en-IN",
        outcome: "handoff",
        collected: {},
        events: [{ type: "handoff_requested" }],
        latency: [],
        failure_reason: null,
      }),
    ).toBe(true);
    expect(await rowOf(scope, id)).toMatchObject({
      status: "in_progress",
      outcome: "handoff",
    });
  });

  test("in production the phone line's addresses must be https and wss", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("PUBLIC_BASE_URL", "http://app.example.com");
    vi.stubEnv("RUNTIME_PUBLIC_URL", "ws://voice.example.com");
    expect(publicBaseUrl()).toBeUndefined();
    expect(runtimePublicWsUrl()).toBeUndefined();
    vi.stubEnv("PUBLIC_BASE_URL", "https://app.example.com");
    vi.stubEnv("RUNTIME_PUBLIC_URL", "https://voice.example.com");
    expect(publicBaseUrl()).toBe("https://app.example.com");
    expect(runtimePublicWsUrl()).toBe("wss://voice.example.com");
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("RUNTIME_PUBLIC_URL", "ws://localhost:7860");
    expect(runtimePublicWsUrl()).toBe("ws://localhost:7860");
  });
});

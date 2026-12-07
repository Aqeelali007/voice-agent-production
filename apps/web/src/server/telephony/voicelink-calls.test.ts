import { randomBytes, randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { POST as runtimeHangup } from "@/app/api/runtime/telephony/hangup/route";
import { POST as runtimeTransfer } from "@/app/api/runtime/telephony/transfer/route";
import { POST as connect } from "@/app/api/runtime/telephony/voicelink/connect/route";
import { POST as status } from "@/app/api/telephony/voicelink/status/route";
import { db } from "@/db";
import {
  agents,
  agentVersions,
  calls,
  phoneNumbers,
  telephonyAccounts,
  users,
} from "@/db/schema";
import { createAgent } from "@/server/agents/agents";
import { addCredits, creditBalance } from "@/server/billing/credits";
import { startingOrganization } from "@/server/organizations";
import { closeStaleCall } from "@/server/telephony/call-minutes";
import { readSessionToken } from "@/server/runtime/session";
import {
  callTicket,
  readCallTicket,
  readWorkspaceTicket,
  workspaceTicket,
} from "@/server/telephony/voicelink-tickets";
import { placeCall } from "@/server/telephony/outbound";
import { ensureRouting } from "@/server/telephony/voicelink";
import { type OrgScope, withOrg } from "@/server/tenancy";

// VoiceLink calls with fetch stubbed: inbound webhook, end-of-call webhook, outbound add_lead, routing setup.

const BASE = "https://app.example.com";
const API = "https://app.voicelink.test/api/v1";
const DID = "+919484959123";
const CUSTOMER = "+919848012345";

let leads: Record<string, unknown>[] = [];
let leadStatus = 200;
let runtimeDown = false;
let leadWants: RegExp | undefined; // the only did_number form VoiceLink knows
let routeCalls: { method: string; path: string; body?: unknown }[] = [];
let bots: unknown[] = [];
let routes: unknown[] = [];

beforeEach(() => {
  vi.stubEnv("PUBLIC_BASE_URL", BASE);
  vi.stubEnv("RUNTIME_PUBLIC_URL", "https://voice.example.com");
  vi.stubEnv("RUNTIME_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv("CREDENTIALS_KEY", randomBytes(32).toString("base64"));
  vi.stubEnv("VOICELINK_USERNAME", "reseller");
  vi.stubEnv("VOICELINK_PASSWORD", "pw-secret");
  vi.stubEnv("VOICELINK_PRICE_MARKUP_PAISE", "0");
  vi.stubEnv("VOICELINK_API_URL", API);
  vi.stubEnv("CALL_PRICE_PAISE_PER_MINUTE", "100");
  leads = [];
  leadStatus = 200;
  leadWants = undefined;
  runtimeDown = false;
  routeCalls = [];
  bots = [];
  routes = [];
  const ok = (data: unknown) =>
    Response.json({ data, status: true, message: "ok" });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      if (new URL(input).host === "voice.example.com")
        return runtimeDown
          ? Promise.reject(new TypeError("fetch failed"))
          : Response.json({ status: "ok" });
      const path = new URL(input).pathname.replace("/api/v1", "");
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (path === "/auth/login") return ok({ access_token: "tok-0123456789" });
      routeCalls.push({ method: init?.method ?? "GET", path, body });
      if (path === "/add_lead") {
        leads.push(body);
        if (leadWants && !leadWants.test(body.did_number))
          return Response.json(
            { status: false, message: "DID number not found." },
            { status: 404 },
          );
        return leadStatus === 200
          ? ok({ outbound_queue_id: 7 })
          : Response.json({ status: false }, { status: leadStatus });
      }
      if (path === "/websocket-bot/list") return ok(bots);
      if (path === "/websocket-bot/create") {
        bots.push({ id: 5, ...body });
        return ok({ id: 5 });
      }
      if (path === "/websocket-bot/update/5") {
        Object.assign(bots[0] as object, body);
        return ok({});
      }
      if (path === "/call-routing/list") return ok(routes);
      if (path === "/call-routing/create") {
        routes.push({ id: 9, did_id: body.did_id });
        return ok({ id: 9 });
      }
      if (path.startsWith("/call-routing/update/")) return ok({});
      return Response.json({}, { status: 404 });
    }),
  );
  for (const level of ["log", "info", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

let seq = 0;
async function line({
  kyc = "completed",
  credits = 100_000,
  limit,
}: { kyc?: string; credits?: number; limit?: number } = {}) {
  const [user] = await db
    .insert(users)
    .values({ name: "Asha", email: `${randomUUID()}@example.com` })
    .returning({ id: users.id });
  const scope: OrgScope = {
    userId: user!.id,
    ...(await startingOrganization(user!.id)),
    role: "owner",
  };
  const number = `+9194${String(10_000_000 + ++seq).padStart(8, "0")}`;
  const agentId = await createAgent(scope);
  await withOrg(scope.organizationId, async (tx) => {
    const [agent] = await tx
      .select()
      .from(agents)
      .where(eq(agents.id, agentId));
    await tx
      .update(agentVersions)
      .set({
        approvedBy: scope.userId,
        ...(limit && {
          spec: {
            call_limit: { max_seconds: limit, warn_seconds: 0 },
          } as never,
        }),
      })
      .where(eq(agentVersions.id, agent!.draftVersionId!));
    await tx
      .update(agents)
      .set({ status: "ONLINE", deployedVersionId: agent!.draftVersionId })
      .where(eq(agents.id, agentId));
    const [account] = await tx
      .insert(telephonyAccounts)
      .values({
        organizationId: scope.organizationId,
        provider: "voicelink",
        authId: "1001",
        managed: true,
        kycStatus: kyc as never,
        connectedBy: scope.userId,
      })
      .returning({ id: telephonyAccounts.id });
    await tx.insert(phoneNumbers).values({
      organizationId: scope.organizationId,
      accountId: account!.id,
      number,
      provider: "voicelink",
      voicelinkDidId: "77",
      managed: true,
      status: "active",
      monthlyPaise: 1000,
      paidThrough: new Date(Date.now() + 86_400_000),
      agentId,
    });
  });
  if (credits)
    await addCredits({
      organizationId: scope.organizationId,
      paise: credits,
      kind: "topup",
      key: `topup:${randomUUID()}`,
    });
  return { scope, agentId, number };
}

const post = (
  path: string,
  body: unknown,
  { query = "", headers = {} }: { query?: string; headers?: HeadersInit } = {},
) =>
  new Request(`http://internal:3000${path}${query}`, {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
const CONNECT = "/api/runtime/telephony/voicelink/connect";
const rowOf = async (scope: OrgScope, id: string) =>
  (
    await withOrg(scope.organizationId, (tx) =>
      tx.select().from(calls).where(eq(calls.id, id)),
    )
  )[0]!;
type Line = Awaited<ReturnType<typeof line>>;
const wsTicket = (l: Line) => workspaceTicket(l.scope.organizationId)!;
const connectBody = (l: Line, callSid: string = randomUUID(), more = {}) => ({
  workspace: wsTicket(l),
  to: l.number.replace("+", ""),
  from: "9848012345",
  callSid,
  ...more,
});

/** An incoming call through the workspace's bot: the runtime asks to connect it. */
async function answered(l: Line, callSid: string = randomUUID()) {
  const response = await connect(post(CONNECT, connectBody(l, callSid)));
  expect(response.status).toBe(200);
  const { token } = (await response.json()) as { token: string };
  const session = readSessionToken(token)!;
  const json = {
    token,
    webhook_url: `${BASE}/api/telephony/voicelink/status?w=${wsTicket(l)}`,
  };
  return { json, token, session, callId: callSid };
}
const statusReq = (webhook: string, body: unknown, headers: HeadersInit = {}) =>
  post(new URL(webhook).pathname, body, {
    query: new URL(webhook).search,
    headers,
  });

describe("tickets", () => {
  test("a workspace ticket and a call ticket verify only for what they were made for", () => {
    const org = randomUUID();
    const other = randomUUID();
    const call = randomUUID();
    const w = workspaceTicket(org)!;
    expect(w).toMatch(new RegExp(`^${org}\.[A-Za-z0-9_-]{22}$`));
    expect(readWorkspaceTicket(w)).toBe(org);
    // another workspace's id on this tag, a changed tag, junk, and a call ticket used as a workspace one
    expect(readWorkspaceTicket(`${other}.${w.split(".")[1]}`)).toBeUndefined();
    expect(
      readWorkspaceTicket(`${w.slice(0, -1)}${w.endsWith("x") ? "y" : "x"}`),
    ).toBeUndefined();
    expect(readWorkspaceTicket("nope")).toBeUndefined();
    expect(readWorkspaceTicket(callTicket(org, call))).toBeUndefined();
    const t = callTicket(org, call)!;
    expect(readCallTicket(t)).toEqual({ org, call });
    expect(
      readCallTicket(`${other}.${call}.${t.split(".")[2]}`),
    ).toBeUndefined();
    expect(
      readCallTicket(`${org}.${randomUUID()}.${t.split(".")[2]}`),
    ).toBeUndefined();
    expect(readCallTicket(w)).toBeUndefined();
    expect(readCallTicket(undefined)).toBeUndefined();
    vi.stubEnv("RUNTIME_SECRET", randomBytes(32).toString("hex")); // a different secret
    expect(readWorkspaceTicket(w)).toBeUndefined();
    expect(readCallTicket(t)).toBeUndefined();
  });
});

describe("connect: an incoming call", () => {
  test("a valid workspace ticket and a routable number get a token and a call row", async () => {
    const l = await line();
    const { json, session, callId } = await answered(l);
    expect(json.webhook_url.length).toBeLessThanOrEqual(255);
    expect(session).toMatchObject({
      channel: "phone",
      carrier: "voicelink",
      org: l.scope.organizationId,
      agent: l.agentId,
    });
    const row = await rowOf(l.scope, session.call!);
    expect(row).toMatchObject({
      channel: "phone",
      direction: "inbound",
      carrier: "voicelink",
      providerCallId: callId,
      caller: "••••2345",
    });
    expect(row.callerKey).toMatch(/^[0-9a-f]{64}$/);
  });

  test("the same callSid twice makes one row (and a fresh token until the runtime connects)", async () => {
    const l = await line();
    const sid = randomUUID();
    const a = await answered(l, sid);
    const b = await answered(l, sid);
    expect(b.session.call).toBe(a.session.call);
    const rows = await withOrg(l.scope.organizationId, (tx) =>
      tx.select().from(calls),
    );
    expect(rows).toHaveLength(1);
  });

  test("call ids with dots, @ and : are accepted (VoiceLink's own look like 1764828073.53871)", async () => {
    const l = await line();
    for (const sid of ["1764828073.53871", "abc@10.0.0.1:5060", "a.b"]) {
      const r = await connect(post(CONNECT, connectBody(l, sid)));
      expect(r.status).toBe(sid === "a.b" ? 400 : 200); // under 4 characters is refused
    }
    const a = await answered(l, "1764828073.99999");
    await status(
      statusReq(a.json.webhook_url, {
        callId: a.callId,
        callStatus: "completed",
      }),
    );
    expect((await rowOf(l.scope, a.session.call!)).status).toBe("ended");
  });

  test("a 10-digit number is read as +91", async () => {
    const l = await line();
    const body = connectBody(l, randomUUID(), { to: l.number.slice(3) });
    expect((await connect(post(CONNECT, body))).status).toBe(200);
  });

  test("every refusal is an empty 4xx", async () => {
    const l = await line();
    const other = await line();
    const refused = async (body: unknown) => {
      const r = await connect(post(CONNECT, body));
      expect(r.status).toBeGreaterThanOrEqual(400);
      expect(r.status).toBeLessThan(500);
      expect(await r.text()).toBe("");
    };
    await refused("not json");
    await refused({}); // neither ticket nor workspace
    await refused({
      ...connectBody(l),
      ticket: callTicket(l.scope.organizationId, randomUUID()),
    }); // both
    await refused({ ...connectBody(l), extra: 1 });
    await refused({
      ...connectBody(l),
      workspace: `${wsTicket(l).slice(0, -1)}${wsTicket(l).endsWith("x") ? "y" : "x"}`,
    }); // tampered
    await refused({ ...connectBody(l), workspace: wsTicket(other) }); // a number of another workspace
    await refused(connectBody(l, randomUUID(), { to: "919000000001" })); // unknown number
    await refused(connectBody(l, randomUUID(), { to: undefined }));
    await refused({ ...connectBody(l), callSid: undefined }); // no sid: no call row
    const unverified = await line({ kyc: "pending" });
    await refused(connectBody(unverified));
    const broke = await line({ credits: 0 });
    await refused(connectBody(broke));
    const rows = await withOrg(l.scope.organizationId, (tx) =>
      tx.select().from(calls),
    );
    expect(rows).toHaveLength(0);
  });
});

describe("end of call", () => {
  const connect = (s: OrgScope, id: string) =>
    withOrg(s.organizationId, (tx) =>
      tx
        .update(calls)
        .set({ connectedAt: new Date(Date.now() - 90_000) })
        .where(eq(calls.id, id)),
    );

  test.each([
    [
      "dynamic post-call",
      (id: string) => ({
        callId: id,
        callStatus: "completed",
        durationSeconds: 90,
      }),
    ],
    ["call.ended", (id: string) => ({ event: "call.ended", callId: id })],
    [
      "call.completed nested",
      (id: string) => ({ event: "call.completed", call: { callId: id } }),
    ],
  ])("%s ends the call and bills once", async (_name, shape) => {
    const l = await line();
    const a = await answered(l);
    const id = a.session.call!;
    await connect(l.scope, id);
    const before = await creditBalance(l.scope);
    const early = await status(
      statusReq(a.json.webhook_url, {
        event: "call.answered",
        callId: a.callId,
      }),
    );
    expect(early.status).toBe(200);
    expect((await rowOf(l.scope, id)).status).toBe("in_progress");
    expect(
      (await status(statusReq(a.json.webhook_url, shape(a.callId)))).status,
    ).toBe(200);
    expect((await rowOf(l.scope, id)).status).toBe("ended");
    const after = await creditBalance(l.scope);
    expect(before - after).toBe(200); // 2 started minutes at 100 paise
    await status(statusReq(a.json.webhook_url, shape(a.callId)));
    expect(await creditBalance(l.scope)).toBe(after);
  });

  test("a post-call with no event ends the call only if it says the call is over", async () => {
    const l = await line();
    const a = await answered(l);
    const id = a.session.call!;
    for (const body of [
      { callId: a.callId },
      { callId: a.callId, callStatus: "ringing" },
      { callId: a.callId, status: "initiated" },
    ]) {
      expect((await status(statusReq(a.json.webhook_url, body))).status).toBe(
        200,
      );
      expect((await rowOf(l.scope, id)).status).toBe("in_progress");
    }
    expect(
      (
        await status(
          statusReq(a.json.webhook_url, {
            callId: a.callId,
            durationSeconds: 12,
          }),
        )
      ).status,
    ).toBe(200);
    expect((await rowOf(l.scope, id)).status).toBe("ended");
  });

  test("a bad or missing ticket, another call's id, and a body that isn't JSON change nothing", async () => {
    const l = await line();
    const a = await answered(l);
    const url = new URL(a.json.webhook_url);
    const t = wsTicket(l);
    const tampered = `${t.slice(0, -1)}${t.endsWith("x") ? "y" : "x"}`;
    for (const query of [
      "",
      `?w=${tampered}`,
      `?w=${wsTicket(await line())}`, // another workspace's own ticket: it finds no call of ours there
    ]) {
      const r = await status(
        post(url.pathname, { callId: a.callId }, { query }),
      );
      expect(r.status).toBe(
        query === "" || query.endsWith(tampered) ? 401 : 200,
      );
    }
    expect(
      (
        await status(
          statusReq(a.json.webhook_url, { callId: "other-call-id-123" }),
        )
      ).status,
    ).toBe(200);
    expect((await rowOf(l.scope, a.session.call!)).status).toBe("in_progress");
    expect((await status(statusReq(a.json.webhook_url, "nope"))).status).toBe(
      400,
    );
  });

  test("the call is found by its provider id, whichever name or nesting carries it", async () => {
    const l = await line();
    for (const shape of [
      (id: string) => ({ call_sid: id, callStatus: "completed" }),
      (id: string) => ({ event: "call.ended", call: { callSid: id } }),
    ]) {
      const a = await answered(l);
      await status(statusReq(a.json.webhook_url, shape(a.callId)));
      expect((await rowOf(l.scope, a.session.call!)).status).toBe("ended");
    }
  });
});

describe("stale calls", () => {
  test("the daily closer bills a stale connected VoiceLink call", async () => {
    const l = await line();
    const a = await answered(l);
    const id = a.session.call!;
    const connected = new Date(Date.now() - 6 * 3_600_000);
    await withOrg(l.scope.organizationId, (tx) =>
      tx
        .update(calls)
        .set({
          connectedAt: connected,
          endedAt: new Date(connected.getTime() + 90_000),
        })
        .where(eq(calls.id, id)),
    );
    const before = await creditBalance(l.scope);
    expect(await closeStaleCall(l.scope.organizationId, id)).toBe(true);
    expect(before - (await creditBalance(l.scope))).toBe(200);
    expect((await rowOf(l.scope, id)).status).toBe("ended");
  });
});

describe("stale calls by carrier", () => {
  test("a call with no carrier is billed as Vobiz, even when the agent also has a VoiceLink number", async () => {
    const l = await line();
    const a = await answered(l);
    const id = a.session.call!;
    const connected = new Date(Date.now() - 6 * 3_600_000);
    await withOrg(l.scope.organizationId, (tx) =>
      tx
        .update(calls)
        .set({
          carrier: null,
          connectedAt: connected,
          endedAt: new Date(connected.getTime() + 90_000),
        })
        .where(eq(calls.id, id)),
    );
    const before = await creditBalance(l.scope);
    expect(await closeStaleCall(l.scope.organizationId, id)).toBe(true);
    expect(await creditBalance(l.scope)).toBe(before); // no Vobiz account: not charged on the VoiceLink one
  });
});

describe("outbound", () => {
  const place = (l: Line) =>
    placeCall(l.scope, l.agentId, { to: CUSTOMER, consent: true });
  const ticketOf = (url: string) => new URL(url).searchParams.get("t")!;

  test("a number VoiceLink writes without the country code is found on the next form; the client is named", async () => {
    const l = await line();
    leadWants = /^\d{10}$/;
    expect((await place(l)).callId).toBeTruthy();
    expect(leads.map((x) => (x as { did_number: string }).did_number)).toEqual([
      `91${l.number.slice(3)}`,
      l.number.slice(3),
    ]);
    expect(leads[0]).toHaveProperty("client_id");
  });

  test("a voice address that doesn't answer is said plainly and nothing is dialled", async () => {
    const l = await line();
    runtimeDown = true;
    expect((await place(l)).error).toContain("RUNTIME_PUBLIC_URL");
    expect(leads).toHaveLength(0);
  });

  test("add_lead gets a 10-digit customer, country code 91 and short ticket addresses; the runtime trades the ticket for a token", async () => {
    const l = await line();
    const placed = await place(l);
    expect(placed.callId).toBeTruthy();
    expect(leads[0]).toMatchObject({
      did_number: `91${l.number.slice(3)}`,
      customer_number: "9848012345",
      country_code: "91",
    });
    const lead = leads[0] as { websocket_url: string; webhook_url: string };
    expect(lead.websocket_url).toMatch(
      /^wss:\/\/voice\.example\.com\/voicelink\/ws\?t=/,
    );
    expect(lead.websocket_url.length).toBeLessThanOrEqual(255);
    expect(lead.webhook_url).toBe(
      `${BASE}/api/telephony/voicelink/status?w=${wsTicket(l)}`,
    );
    expect(lead).not.toHaveProperty("call_limit");
    expect((await rowOf(l.scope, placed.callId!)).direction).toBe("outbound");

    const ticket = ticketOf(lead.websocket_url);
    expect(readCallTicket(ticket)).toEqual({
      org: l.scope.organizationId,
      call: placed.callId,
    });
    const sid = randomUUID();
    const r = await connect(post(CONNECT, { ticket, callSid: sid }));
    expect(r.status).toBe(200);
    const { token } = (await r.json()) as { token: string };
    expect(readSessionToken(token)).toMatchObject({
      carrier: "voicelink",
      channel: "phone",
      call: placed.callId,
    });
    expect((await rowOf(l.scope, placed.callId!)).providerCallId).toBe(sid);
    // the same sid again is fine; a different sid for the same call, and a ticket that isn't a call's, are not
    expect(
      (await connect(post(CONNECT, { ticket, callSid: sid }))).status,
    ).toBe(200);
    expect(
      (await connect(post(CONNECT, { ticket, callSid: randomUUID() }))).status,
    ).toBe(404);
    expect((await connect(post(CONNECT, { ticket: wsTicket(l) }))).status).toBe(
      401,
    );
    expect(
      (
        await connect(
          post(CONNECT, {
            ticket: `${ticket.slice(0, -1)}${ticket.endsWith("x") ? "y" : "x"}`,
          }),
        )
      ).status,
    ).toBe(401);
  });

  test("a failure: a 5xx stays in progress, a clear refusal marks the call failed", async () => {
    const l = await line();
    await place(l);
    leadStatus = 500;
    const failed = await place(l);
    expect(failed.error).toContain("didn't confirm");
    const withStatus = async (status: string) =>
      withOrg(l.scope.organizationId, (tx) =>
        tx
          .select()
          .from(calls)
          .where(eq(calls.status, status as never)),
      );
    expect(await withStatus("failed")).toHaveLength(0);
    expect(await withStatus("in_progress")).toHaveLength(2);
    leadStatus = 422;
    expect((await place(l)).error).toContain("couldn't place");
    expect(await withStatus("failed")).toHaveLength(1);
  });

  test("an address over 255 characters fails the call before VoiceLink is asked, logging lengths only", async () => {
    vi.stubEnv(
      "RUNTIME_PUBLIC_URL",
      `https://voice.example.com/${"a".repeat(250)}`,
    );
    const l = await line();
    const r = await place(l);
    expect(r.error).toContain("couldn't place");
    expect(leads).toHaveLength(0);
    const failed = await withOrg(l.scope.organizationId, (tx) =>
      tx.select().from(calls).where(eq(calls.status, "failed")),
    );
    expect(failed).toHaveLength(1);
    const logged = vi.mocked(console.warn).mock.calls.flat().join(" ");
    expect(logged).toContain("too long");
    expect(logged).not.toContain("aaaa");
  });

  test("the token carries max_seconds: the credits' allowance, or the agent's limit if shorter", async () => {
    const l = await line({ credits: 500 }); // 5 minutes at 100 paise
    expect((await answered(l)).session.max_seconds).toBe(300);
    const limited = await line({ limit: 600 });
    expect((await answered(limited)).session.max_seconds).toBe(600);
    await place(limited);
    const lead = leads.at(-1) as { websocket_url: string };
    const r = await connect(
      post(CONNECT, { ticket: ticketOf(lead.websocket_url) }),
    );
    const { token } = (await r.json()) as { token: string };
    expect(readSessionToken(token)!.max_seconds).toBe(600);
  });

  test("the call row records its carrier, inbound and outbound", async () => {
    const l = await line();
    const a = await answered(l);
    expect((await rowOf(l.scope, a.session.call!)).carrier).toBe("voicelink");
    const placed = await place(l);
    expect((await rowOf(l.scope, placed.callId!)).carrier).toBe("voicelink");
  });
});

describe("routing setup", () => {
  const bot = (more = {}) => ({
    clientId: "1001",
    botName: "Voice agent (ws abc12345)",
    didId: "77",
    didNumber: DID,
    wsUrl: "wss://v/voicelink/ws?w=T",
    webhookUrl: "https://a/s?w=T",
    ...more,
  });

  test("the workspace's bot is created once with its client, then each DID is routed to it, created then updated", async () => {
    expect(await ensureRouting(bot())).toBe(true);
    expect(await ensureRouting(bot())).toBe(true);
    expect(
      await ensureRouting(bot({ didId: "78", didNumber: "+919484959124" })),
    ).toBe(true);
    const paths = routeCalls.map((c) => c.path);
    expect(paths.filter((p) => p === "/websocket-bot/create")).toHaveLength(1);
    expect(paths.filter((p) => p === "/call-routing/create")).toHaveLength(
      1 + 1,
    );
    expect(paths.filter((p) => p === "/call-routing/update/9")).toHaveLength(1);
    expect(
      routeCalls.find((c) => c.path === "/websocket-bot/create")!.body,
    ).toMatchObject({
      bot_name: "Voice agent (ws abc12345)",
      client_id: 1001,
      websocket_api: 0,
      audio_format: "alaw",
      status: 1,
      websocket_url: "wss://v/voicelink/ws?w=T",
      webhook_url: "https://a/s?w=T",
    });
    expect(
      routeCalls.find((c) => c.path === "/websocket-bot/list"),
    ).toBeTruthy();
    expect(
      routeCalls.find((c) => c.path === "/call-routing/create")!.body,
    ).toMatchObject({
      did_id: 77,
      for_inbound_call: 3,
      inbound_websocket_bot_id: 5,
      for_outbound_call: 3,
      outbound_websocket_bot_id: 5,
      status: 1,
    });
  });

  test("a changed address updates the bot instead of creating another", async () => {
    await ensureRouting(bot());
    await ensureRouting(bot({ wsUrl: "wss://v/voicelink/ws?w=OTHER" }));
    const paths = routeCalls.map((c) => c.path);
    expect(paths.filter((p) => p === "/websocket-bot/create")).toHaveLength(1);
    expect(paths.filter((p) => p === "/websocket-bot/update/5")).toHaveLength(
      1,
    );
  });
});

describe("hang up and transfer", () => {
  test("the runtime's hang-up is a no-op and a transfer is refused", async () => {
    const l = await line();
    const a = await answered(l);
    const req = (path: string) =>
      new NextRequest(`http://localhost:3000${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${a.token}` },
      });
    const hung = await runtimeHangup(req("/api/runtime/telephony/hangup"));
    expect(await hung.json()).toEqual({ ok: true, hung_up: false });
    const transfer = await runtimeTransfer(
      req("/api/runtime/telephony/transfer"),
    );
    expect(transfer.status).toBe(409);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("public routes", () => {
  test("the proxy keeps the KYC upload behind the session; the call webhooks are public", async () => {
    const { proxy } = await import("@/proxy");
    const at = (path: string) =>
      proxy(
        new NextRequest(`http://localhost:3000${path}`, { method: "POST" }),
      );
    expect((await at("/api/telephony/voicelink/kyc-document")).status).toBe(
      401,
    );
    expect((await at("/api/runtime/telephony/voicelink/connect")).status).toBe(
      200,
    );
    expect((await at("/api/telephony/voicelink/status")).status).toBe(200);
  });

  test("Vobiz's answer route refuses a VoiceLink number", async () => {
    const { POST: vobizAnswer } =
      await import("@/app/api/telephony/vobiz/answer/route");
    const { connectVobiz } = await import("@/server/telephony/telephony");
    const { signCallback } = await import("@/server/telephony/vobiz");
    const l = await line();
    const token = "vobiz-test-token-0123456789abcdef";
    // the workspace also has a Vobiz account (Vobiz's own API is simulated: it owns every number)
    vi.mocked(fetch).mockImplementation(async (url) =>
      String(url).includes("/numbers?")
        ? Response.json({ items: [{ e164: l.number }] })
        : Response.json({}),
    );
    expect(
      await connectVobiz(l.scope, { authId: "MA_TEST01", authToken: token }),
    ).toEqual({});
    const answerUrl = `${BASE}/api/telephony/vobiz/answer`;
    const nonce = String(randomBytes(8).readBigUInt64BE()).padStart(20, "0");
    const response = await vobizAnswer(
      new Request("http://internal:3000/api/telephony/vobiz/answer", {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          ...signCallback(answerUrl, token, nonce),
        },
        body: new URLSearchParams({
          To: l.number,
          From: CUSTOMER,
          CallUUID: randomUUID(),
          Direction: "inbound",
        }).toString(),
      }),
    );
    expect(await response.text()).toContain("<Hangup/>");
    const rows = await withOrg(l.scope.organizationId, (tx) =>
      tx.select().from(calls),
    );
    expect(rows).toHaveLength(0);
  });
});

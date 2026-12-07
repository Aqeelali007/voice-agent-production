import { randomBytes, randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { PATCH, POST } from "@/app/api/runtime/call/route";
import { GET as readSpec } from "@/app/api/runtime/session/route";
import { POST as transferPost } from "@/app/api/runtime/telephony/transfer/route";
import { POST as answer } from "@/app/api/telephony/vobiz/answer/route";
import { POST as hangup } from "@/app/api/telephony/vobiz/hangup/route";
import { POST as transferResult } from "@/app/api/telephony/vobiz/transfer-result/route";
import { db } from "@/db";
import {
  agents,
  agentVersions,
  calls,
  creditEntries,
  phoneNumbers,
  telephonyAccounts,
  users,
} from "@/db/schema";
import { createAgent } from "@/server/agents/agents";
import {
  addCredits,
  creditBalance,
  spendCredits,
} from "@/server/billing/credits";
import { closeLostCalls, endCall, startCall } from "@/server/calls/calls";
import { startingOrganization } from "@/server/organizations";
import {
  createSessionToken,
  readSessionToken,
  type Session,
} from "@/server/runtime/session";
import {
  closeStaleCall,
  closeUnconnectedCalls,
} from "@/server/telephony/call-minutes";
import { callbackUrl, placeCall } from "@/server/telephony/outbound";
import {
  addPhoneNumber,
  assignPhoneNumber,
  connectVobiz,
  getPhoneLine,
} from "@/server/telephony/telephony";
import { signCallback } from "@/server/telephony/vobiz";
import { type OrgScope, withOrg } from "@/server/tenancy";

// Calls whose start report was lost: the end report's connected_seconds is the backup. The clock is fake and stands
// still unless a test moves it; Vobiz is simulated, and nothing leaves the test.

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: async () => {},
  after: () => {}, // the summary and the analysis: not what's tested here
}));

const BASE = "https://app.example.com";
const PATHS = `${BASE}/api/telephony/vobiz`;
const TOKEN = "vobiz-test-token-0123456789abcdef";
const PERSON = "+919848012345";
const PRICE = 150; // paise a minute
const CREDITS = 100_000;
const END = {
  status: "ended",
  language: "en-IN",
  outcome: null,
  collected: {},
  events: [{ type: "heard", text: "hello" }],
  latency: [],
  failure_reason: null,
} as const;

let logs: string[] = [];
let placed: Record<string, string>[] = []; // what Vobiz was asked to place
beforeEach(() => {
  vi.stubEnv("PUBLIC_BASE_URL", BASE);
  vi.stubEnv("RUNTIME_PUBLIC_URL", "https://voice.example.com/");
  vi.stubEnv("RUNTIME_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv("CREDENTIALS_KEY", randomBytes(32).toString("base64"));
  vi.stubEnv("CALL_PRICE_PAISE_PER_MINUTE", String(PRICE));
  vi.stubEnv("CALL_MIN_BALANCE_MINUTES", "");
  placed = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("/numbers?"))
        return Response.json({
          items: [{ e164: new URL(url).searchParams.get("search") }],
        });
      if (url.endsWith("/Call/")) placed.push(JSON.parse(String(init!.body)));
      return Response.json({ message: "ok" });
    }),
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

const wait = (seconds: number) =>
  vi.setSystemTime(Date.now() + Math.round(seconds * 1000));

let numberSeq = 0;
/** A workspace with credits and an online agent on a number from us (or on its own account). The clock stops. */
async function phoneLine({ managed = true, maxSeconds = 0 } = {}) {
  const [user] = await db
    .insert(users)
    .values({ name: "Asha", email: `${randomUUID()}@example.com` })
    .returning({ id: users.id });
  const scope: OrgScope = {
    userId: user!.id,
    ...(await startingOrganization(user!.id)),
    role: "owner",
  };
  await connectVobiz(scope, { authId: "MA_TEST01", authToken: TOKEN });
  const number = `+9180${60_000_000 + ++numberSeq}`;
  expect(await addPhoneNumber(scope, number)).toEqual({});
  const agentId = await createAgent(scope);
  await withOrg(scope.organizationId, async (tx) => {
    const [agent] = await tx
      .select()
      .from(agents)
      .where(eq(agents.id, agentId));
    const spec = {
      knowledge_sources: [],
      handoff: {
        enabled: true,
        team: "billing",
        destination: "+91 80 4000 1111",
        hours: [],
        timezone: "Asia/Kolkata",
        max_wait_secs: 30,
        fallback: "message",
        callback_allowed: false,
      },
      ...(maxSeconds && {
        call_limit: { max_seconds: maxSeconds, warn_seconds: 0 },
      }),
    } as never;
    await tx
      .update(agentVersions)
      .set({ spec, approvedBy: scope.userId })
      .where(eq(agentVersions.id, agent!.draftVersionId!));
    await tx
      .update(agents)
      .set({ status: "ONLINE", deployedVersionId: agent!.draftVersionId })
      .where(eq(agents.id, agentId));
  });
  const { numbers } = await getPhoneLine(scope);
  expect(await assignPhoneNumber(scope, agentId, numbers[0]!.id)).toEqual({});
  if (managed)
    await withOrg(scope.organizationId, async (tx) => {
      await tx.update(telephonyAccounts).set({ managed: true });
      await tx.update(phoneNumbers).set({
        managed: true,
        paidThrough: new Date(Date.now() + 30 * 86_400_000),
      });
    });
  await addCredits({
    organizationId: scope.organizationId,
    paise: CREDITS,
    kind: "topup",
    key: `topup:${randomUUID()}`,
  });
  vi.useFakeTimers({ toFake: ["Date"] });
  return { scope, agentId, number };
}

/** Vobiz's signed callback to `url`. */
const fromVobiz = (
  route: (request: Request) => Promise<Response>,
  url: string,
  fields: Record<string, string>,
) =>
  route(
    new Request(url.replace(BASE, "http://internal:3000"), {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        ...signCallback(
          url.split("?")[0]!,
          TOKEN,
          String(randomBytes(8).readBigUInt64BE()).padStart(20, "0"),
        ),
      },
      body: new URLSearchParams(fields).toString(),
    }),
  );
const fromRuntime = (
  token: string,
  method = "GET",
  body?: unknown,
  path = "call",
) =>
  new NextRequest(`http://localhost:3000/api/runtime/${path}`, {
    method,
    headers: { authorization: `Bearer ${token}` },
    body: typeof body === "string" ? body : JSON.stringify(body), // a string is sent as it is
  });
const tokenIn = async (response: Response) =>
  (await response.text()).match(/token=([^<]+)</)![1]!;

const start = (token: string) =>
  POST(fromRuntime(token, "POST", { mode: "voice", channel: "phone" }));
/** The end report; `connected_seconds` is left out when undefined, as an older runtime does. */
const report = (token: string, connected_seconds?: unknown, more = {}) =>
  PATCH(fromRuntime(token, "PATCH", { ...END, connected_seconds, ...more }));

const rowOf = async (scope: OrgScope, id: string) =>
  (
    await withOrg(scope.organizationId, (tx) =>
      tx.select().from(calls).where(eq(calls.id, id)),
    )
  )[0]!;
/** The minutes charged for each charged call of the workspace. */
const charged = async (scope: OrgScope) => {
  const entries = await withOrg(scope.organizationId, (tx) =>
    tx
      .select()
      .from(creditEntries)
      .where(eq(creditEntries.kind, "call_minutes")),
  );
  return entries.map((e) => -e.paise / PRICE);
};
const setStart = (scope: OrgScope, id: string, startedAt = new Date()) =>
  withOrg(scope.organizationId, (tx) =>
    tx.update(calls).set({ startedAt }).where(eq(calls.id, id)),
  );

/** An incoming call, answered now; its runtime session connects 2 seconds later, which is now on return. */
async function incoming(options = {}) {
  const line = await phoneLine(options);
  const uuid = randomUUID();
  const token = await tokenIn(
    await fromVobiz(answer, `${PATHS}/answer`, {
      CallUUID: uuid,
      From: PERSON,
      To: line.number,
      Direction: "inbound",
    }),
  );
  const session = readSessionToken(token)!;
  await setStart(line.scope, session.sid); // the test's clock, not the database's
  wait(2);
  return { ...line, uuid, token, session, id: session.sid };
}
type Call = Awaited<ReturnType<typeof incoming>>;

const hangUp = (call: Pick<Call, "uuid" | "number">, Duration = "9999") =>
  fromVobiz(hangup, `${PATHS}/hangup`, {
    CallUUID: call.uuid,
    From: PERSON,
    To: call.number,
    Duration,
  });

describe("a lost start report, one session", () => {
  test.each([
    [0, []],
    [0.4, [1]],
    [59.9, [1]],
    [60, [1]],
    [60.001, [2]],
    [120, [2]],
    [121, [3]],
  ])(
    "the end report ends the call: %s connected seconds cost %j minutes, however late the report is",
    async (seconds, minutes) => {
      const call = await incoming();
      wait(seconds);
      wait(15); // retries
      expect((await report(call.token, seconds)).status).toBe(200);
      expect(await charged(call.scope)).toEqual(minutes);
      const row = await rowOf(call.scope, call.id);
      expect(row.status).toBe("ended");
      expect(row.endedAt!.getTime() - row.connectedAt!.getTime()).toBe(
        Math.floor(seconds * 1000),
      );
    },
  );

  test.each(["9999", "1", "0", "60000", "x"])(
    "Vobiz's hang-up first (Duration %s), the report later: charged once, for the connected time",
    async (duration) => {
      const call = await incoming();
      wait(61);
      const hungUpAt = new Date();
      await hangUp(call, duration);
      expect(await charged(call.scope)).toEqual([]);
      wait(15);
      for (let i = 0; i < 2; i++)
        expect((await report(call.token, 61)).status).toBe(200); // its first reply was lost
      await hangUp(call, duration);
      expect(await charged(call.scope)).toEqual([2]);
      expect(await rowOf(call.scope, call.id)).toMatchObject({
        connectedAt: new Date(hungUpAt.getTime() - 61_000),
        endedAt: hungUpAt,
      });
    },
  );

  test("the report first, then Vobiz's hang-up, and the report again: charged once", async () => {
    const call = await incoming();
    wait(61);
    await report(call.token, 61);
    wait(30);
    await hangUp(call);
    await report(call.token, 300);
    expect(await charged(call.scope)).toEqual([2]);
  });

  test("a placed call is never charged for ringing, even if the seconds claim more", async () => {
    for (const claimed of [61, 14_700]) {
      const line = await phoneLine();
      const { callId } = await placeCall(line.scope, line.agentId, {
        to: PERSON,
        consent: true,
      });
      await setStart(line.scope, callId!);
      wait(290); // it rings
      const answeredAt = Date.now();
      const token = await tokenIn(
        await fromVobiz(answer, placed.at(-1)!.answer_url!, {
          CallUUID: randomUUID(),
        }),
      );
      wait(2);
      wait(61);
      await report(token, claimed);
      expect(await charged(line.scope)).toEqual([2]);
      const { connectedAt } = await rowOf(line.scope, callId!);
      expect(connectedAt!.getTime()).toBeGreaterThanOrEqual(answeredAt);
      vi.useRealTimers();
    }
  });

  test("a placed call nobody answered, then hung up, costs nothing", async () => {
    const line = await phoneLine();
    const { callId } = await placeCall(line.scope, line.agentId, {
      to: PERSON,
      consent: true,
    });
    wait(45);
    await fromVobiz(hangup, placed[0]!.hangup_url!, {
      CallUUID: randomUUID(),
    });
    expect(await rowOf(line.scope, callId!)).toMatchObject({
      status: "failed",
      connectedAt: null,
    });
    expect(await charged(line.scope)).toEqual([]);
  });

  test.each([0, 600])(
    "a token with a %s-second call limit can't charge for time before its answer or after the hang-up",
    async (maxSeconds) => {
      const call = await incoming({ maxSeconds });
      await setStart(
        call.scope,
        call.id,
        new Date(Date.now() - 20 * 60_000), // a retry's token, long after the row
      );
      wait(58);
      await hangUp(call, "86400");
      wait(50 * 60); // the token is still valid
      expect((await report(call.token, 3_000)).status).toBe(200);
      expect(await charged(call.scope)).toEqual([1]);
      const row = await rowOf(call.scope, call.id);
      expect(row.connectedAt!.getTime()).toBeLessThan(row.endedAt!.getTime());
      expect(row.endedAt!.getTime()).toBeLessThan(Date.now() - 49 * 60_000);
    },
  );

  test("a call closeUnconnectedCalls closed is charged once by its late report, only up to when it was closed", async () => {
    const call = await incoming();
    wait(256 * 60);
    await withOrg(call.scope.organizationId, (tx) =>
      closeUnconnectedCalls(tx, call.scope.organizationId),
    );
    const closed = await rowOf(call.scope, call.id);
    expect(closed.status).toBe("failed");
    wait(600);
    expect((await report(call.token, 600)).status).toBe(401); // its token has expired
    const late = { ...END, events: [], latency: [], connected_seconds: 600 };
    expect(await endCall(call.session, late)).toBe(true); // say it hadn't
    expect(await endCall(call.session, late)).toBe(false);
    expect(await charged(call.scope)).toEqual([10]);
    expect((await rowOf(call.scope, call.id)).endedAt).toEqual(closed.endedAt);
  });

  test("a call the daily job closed and charged isn't charged again or given another connection", async () => {
    const call = await incoming();
    await withOrg(call.scope.organizationId, (tx) =>
      tx
        .update(calls)
        .set({
          connectedAt: new Date(),
          endedAt: new Date(Date.now() + 90_000),
        })
        .where(eq(calls.id, call.id)),
    );
    wait(256 * 60);
    expect(await closeStaleCall(call.scope.organizationId, call.id)).toBe(true);
    const { connectedAt } = await rowOf(call.scope, call.id);
    await endCall(call.session, {
      ...END,
      events: [],
      latency: [],
      connected_seconds: 9_000,
    });
    expect(await charged(call.scope)).toEqual([2]);
    expect((await rowOf(call.scope, call.id)).connectedAt).toEqual(connectedAt);
  });

  test("a connected call past its limit is closed as Connection lost and charged once, for the known time only", async () => {
    const call = await incoming();
    await withOrg(call.scope.organizationId, (tx) =>
      tx
        .update(calls)
        .set({
          connectedAt: new Date(),
          endedAt: new Date(Date.now() + 90_000),
          events: [{ type: "heard", text: "Hello?" }], // saved as the call ran
        })
        .where(eq(calls.id, call.id)),
    );
    wait(256 * 60);
    await closeLostCalls(call.scope.organizationId);
    await closeLostCalls(call.scope.organizationId); // again: nothing more
    const closed = await rowOf(call.scope, call.id);
    expect(closed).toMatchObject({
      status: "ended",
      failureReason: "Connection lost",
    });
    expect(await charged(call.scope)).toEqual([2]);
  });

  test("a phone call that never connected is not closed or charged by the lost-call check", async () => {
    const call = await incoming();
    wait(256 * 60);
    await closeLostCalls(call.scope.organizationId);
    expect((await rowOf(call.scope, call.id)).status).toBe("in_progress");
    expect(await charged(call.scope)).toEqual([]);
  });

  test("two reports, or a report and a hang-up, at the same time: charged once", async () => {
    for (const other of ["report", "hangup"]) {
      for (const reportFirst of [true, false]) {
        const call = await incoming();
        wait(61);
        const work = [
          () => report(call.token, 61),
          () => (other === "report" ? report(call.token, 61) : hangUp(call)),
        ];
        if (!reportFirst) work.reverse();
        await Promise.all(work.map((w) => w()));
        expect(await charged(call.scope)).toEqual([2]);
        vi.useRealTimers();
      }
    }
  });

  test("what the balance can't cover is noted, never taken below zero or later", async () => {
    const call = await incoming();
    await spendCredits({
      organizationId: call.scope.organizationId,
      paise: CREDITS - 100,
      kind: "adjustment",
      key: "leave-100",
    });
    wait(61);
    await hangUp(call);
    await report(call.token, 61);
    await report(call.token, 61);
    expect(await creditBalance(call.scope)).toBe(0);
    expect(await charged(call.scope)).toEqual([100 / PRICE]);
  });

  test("with no price set, nothing is charged and the log says so", async () => {
    const call = await incoming();
    vi.stubEnv("CALL_PRICE_PAISE_PER_MINUTE", "");
    wait(61);
    await report(call.token, 61);
    expect(await charged(call.scope)).toEqual([]);
    expect(logs.join("\n")).toContain("not charged, no price set");
    expect(logs.join("\n")).not.toContain(call.token);
  });

  test("a failed call that really connected is charged; one whose session never connected isn't", async () => {
    const failed = await incoming();
    wait(61);
    await report(failed.token, 61, { status: "failed", failure_reason: "x" });
    expect(await charged(failed.scope)).toEqual([2]);
    vi.useRealTimers();

    const never = await incoming();
    await readSpec(fromRuntime(never.token, "GET", undefined, "session")); // reading the spec isn't a connection
    expect((await rowOf(never.scope, never.id)).connectedAt).toBeNull();
    wait(61);
    await hangUp(never);
    expect(await rowOf(never.scope, never.id)).toMatchObject({
      status: "ended",
      connectedAt: null,
    });
    expect(await charged(never.scope)).toEqual([]);
  });

  test("a workspace's own account, and other workspaces, are never charged", async () => {
    const other = await incoming();
    vi.useRealTimers();
    const own = await incoming({ managed: false });
    wait(61);
    expect((await report(own.token, 61)).status).toBe(200);
    expect((await rowOf(own.scope, own.id)).connectedAt).not.toBeNull();
    // another workspace's session naming this one's call
    const stranger = { ...own.session, sid: other.id, call: other.id };
    expect((await report(createSessionToken(stranger), 61)).status).toBe(401);
    expect(
      await endCall(stranger, {
        ...END,
        events: [],
        latency: [],
        connected_seconds: 61,
      }),
    ).toBe(false);
    for (const { scope } of [own, other])
      expect(await creditBalance(scope)).toBe(CREDITS);
    expect(await rowOf(other.scope, other.id)).toMatchObject({
      status: "in_progress",
      connectedAt: null,
    });
  });
});

describe("the end report's connected_seconds", () => {
  test.each([
    ["null", "null"],
    ["negative", "-1"],
    ["not a number", '"61"'],
    ["NaN", "NaN"],
    ["not finite", "1e999"],
    ["longer than any token lasts", "14701"],
  ])("%s is refused, and the real report still lands", async (_what, value) => {
    const call = await incoming();
    wait(61);
    const body = JSON.stringify(END).replace(
      /}$/,
      `,"connected_seconds":${value}}`,
    );
    const refused = await PATCH(fromRuntime(call.token, "PATCH", body));
    expect(refused.status).toBe(400);
    expect(await rowOf(call.scope, call.id)).toMatchObject({
      status: "in_progress",
      connectedAt: null,
    });
    expect((await report(call.token, 61)).status).toBe(200);
    expect(await charged(call.scope)).toEqual([2]);
  });

  test("without it (an older runtime) a lost start stays uncharged, as before", async () => {
    const call = await incoming();
    wait(61);
    expect((await report(call.token)).status).toBe(200);
    expect(await rowOf(call.scope, call.id)).toMatchObject({
      status: "ended",
      connectedAt: null,
    });
    expect(await charged(call.scope)).toEqual([]);
  });

  test("a browser test call can't send it, and is never charged", async () => {
    const { scope, agentId } = await phoneLine();
    const [agent] = await withOrg(scope.organizationId, (tx) =>
      tx.select().from(agents).where(eq(agents.id, agentId)),
    );
    const session: Session = {
      sid: randomUUID(),
      org: scope.organizationId,
      user: scope.userId,
      agent: agentId,
      version: agent!.draftVersionId!,
      exp: Math.floor(Date.now() / 1000) + 3600,
    };
    const token = createSessionToken(session);
    await startCall(session, { mode: "voice" });
    wait(61);
    expect((await report(token, 61)).status).toBe(400);
    const direct = { ...END, events: [], latency: [], connected_seconds: 61 };
    expect(await endCall(session, direct)).toBe(true);
    expect(await rowOf(scope, session.sid)).toMatchObject({
      channel: "browser",
      connectedAt: null,
    });
    expect(await charged(scope)).toEqual([]);
  });

  test.each(["report", "hangup"])(
    "a normal call, its start reported, is charged the same as before whatever it says (%s first)",
    async (first) => {
      const call = await incoming();
      expect((await start(call.token)).status).toBe(200);
      const connectedAt = new Date();
      await withOrg(call.scope.organizationId, (tx) =>
        tx.update(calls).set({ connectedAt }).where(eq(calls.id, call.id)),
      ); // the test's clock, not the database's
      wait(59);
      if (first === "hangup") await hangUp(call);
      else wait(2); // its charge runs until the report
      await report(call.token, 600);
      await hangUp(call);
      expect(await charged(call.scope)).toEqual([first === "hangup" ? 1 : 2]);
      expect((await rowOf(call.scope, call.id)).connectedAt).toEqual(
        connectedAt,
      );
    },
  );

  test("a late start report can't add a connection to a finished call, which its end report still charges", async () => {
    const call = await incoming();
    wait(61);
    await hangUp(call);
    expect((await start(call.token)).status).toBe(401);
    // past the route's check just before the call finished
    expect(
      await startCall(call.session, { mode: "voice", channel: "phone" }),
    ).toBeUndefined();
    expect((await rowOf(call.scope, call.id)).connectedAt).toBeNull();
    await report(call.token, 61);
    expect(
      await startCall(call.session, { mode: "voice", channel: "phone" }),
    ).toBeUndefined();
    expect(await charged(call.scope)).toEqual([2]);
  });

  test("the first start report still wins on a reconnect", async () => {
    const call = await incoming();
    const first = await (await start(call.token)).json();
    const { connectedAt } = await rowOf(call.scope, call.id);
    wait(30);
    expect(await (await start(call.token)).json()).toEqual(first);
    expect((await rowOf(call.scope, call.id)).connectedAt).toEqual(connectedAt);
  });
});

// Each transferred call: its first session connects, asks for the transfer 49 seconds later and loses its stream
// at 50 seconds. Times in the tests are seconds after it connected.
describe("a lost start report, then a transfer", () => {
  async function transferred() {
    const call = await incoming();
    const connected = Date.now();
    const at = (seconds: number) =>
      vi.setSystemTime(connected + seconds * 1000);
    at(49);
    const asked = await transferPost(
      fromRuntime(
        call.token,
        "POST",
        { destination: "x", reason: "x" },
        "telephony/transfer",
      ),
    );
    expect(await asked.json()).toEqual({ state: "dialing" });
    const result = (fields: Record<string, string>) =>
      fromVobiz(
        transferResult,
        callbackUrl(
          "/api/telephony/vobiz/transfer-result",
          "transfer-result",
          call.scope.organizationId,
          call.id,
        ),
        fields,
      );
    return { ...call, connected, at, result };
  }
  /** Seconds after the real connection: never negative, or the customer would be overcharged. */
  const recorded = async (call: Awaited<ReturnType<typeof transferred>>) => {
    const { connectedAt } = await rowOf(call.scope, call.id);
    return connectedAt && (connectedAt.getTime() - call.connected) / 1000;
  };

  test("the first session reports while a person has the call: the final hang-up charges the whole call", async () => {
    const call = await transferred();
    call.at(51);
    await report(call.token, 50, { outcome: "handoff" });
    expect((await rowOf(call.scope, call.id)).status).toBe("in_progress");
    expect(await recorded(call)).toBe(1); // one second late: the report took that long
    expect(await charged(call.scope)).toEqual([]);

    call.at(60);
    await call.result({ DialAction: "answer" });
    call.at(190);
    await hangUp(call);
    await report(call.token, 50);
    expect(await charged(call.scope)).toEqual([4]); // 1 to 190: 189 seconds
  });

  test("the first session's report is very late: the call is still charged from the transfer at the latest", async () => {
    const call = await transferred();
    call.at(60);
    await call.result({ DialAction: "answer" });
    call.at(600);
    await report(call.token, 50);
    expect(await recorded(call)).toBe(49);
    call.at(660);
    await hangUp(call);
    expect(await charged(call.scope)).toEqual([11]); // 49 to 660
  });

  test("the final hang-up comes before the first session's report: charged for what can be proved", async () => {
    const call = await transferred();
    call.at(55);
    await call.result({ DialAction: "answer" });
    call.at(115);
    await hangUp(call, "86400");
    expect(await charged(call.scope)).toEqual([]);
    call.at(125);
    for (let i = 0; i < 2; i++) await report(call.token, 50);
    expect(await recorded(call)).toBe(49);
    expect(await charged(call.scope)).toEqual([2]); // 49 to 115: 66 of the 115 seconds
  });

  /** The team's line is busy, so the caller goes back to the agent at 60 seconds: the later session's token. */
  async function backToAgent() {
    const call = await transferred();
    call.at(60);
    const resumed = await tokenIn(await call.result({ DialStatus: "busy" }));
    expect(readSessionToken(resumed)!.resume).toBe("transfer_failed");
    return { ...call, resumed };
  }

  test("back with the agent, in order: charged once, from the first session's connection", async () => {
    const call = await backToAgent();
    await report(call.token, 50);
    expect(await recorded(call)).toBe(10);
    call.at(62);
    expect((await start(call.resumed)).status).toBe(200);
    expect(await recorded(call)).toBe(10); // unchanged
    call.at(140);
    await report(call.resumed, 78);
    await report(call.resumed, 78);
    await hangUp(call);
    expect(await charged(call.scope)).toEqual([3]); // 10 to 140: 130 seconds
  });

  test("the later session's start report leaves the connection for the first session's report", async () => {
    const call = await backToAgent();
    call.at(62);
    const started = await start(call.resumed);
    expect(started.status).toBe(200);
    expect((await started.json()).started_at).not.toBeNull(); // its time limit still counts from the call's start
    expect(await recorded(call)).toBeNull();
    call.at(63);
    await report(call.token, 50);
    expect(await recorded(call)).toBe(13); // from 63
    call.at(140);
    await report(call.resumed, 78);
    expect(await charged(call.scope)).toEqual([3]); // 13 to 140: 127 seconds
  });

  test("once the first session has reported without seconds, the later session's start counts as before", async () => {
    const call = await backToAgent();
    await report(call.token);
    expect(await recorded(call)).toBeNull();
    call.at(62);
    await start(call.resumed);
    expect(await recorded(call)).not.toBeNull();
  });

  test("the later session reports first: no partial charge, then the first report charges both sessions once", async () => {
    const call = await backToAgent();
    call.at(100);
    await report(call.resumed, 38);
    expect((await rowOf(call.scope, call.id)).status).toBe("ended");
    expect(await recorded(call)).toBeNull();
    expect(await charged(call.scope)).toEqual([]); // 49 to 100 alone would be 1 minute
    call.at(110);
    for (let i = 0; i < 2; i++) {
      await report(call.token, 50);
      await report(call.resumed, 38);
      await hangUp(call);
    }
    expect(await recorded(call)).toBe(15); // the first stream was closed by 65
    expect(await charged(call.scope)).toEqual([2]); // 15 to 100: 85 seconds
  });

  test("hang-up, then the later session, then the first: charged once, only up to the hang-up", async () => {
    const call = await backToAgent();
    call.at(130);
    await hangUp(call, "86400");
    call.at(133);
    await report(call.resumed, 68);
    expect(await charged(call.scope)).toEqual([]);
    call.at(140); // 15 to 140 would be 3 minutes
    await report(call.token, 50);
    expect(await charged(call.scope)).toEqual([2]); // 15 to 130
  });

  test("hang-up, then the first session, then the later: charged once, only up to the hang-up", async () => {
    const call = await backToAgent();
    call.at(130);
    await hangUp(call);
    call.at(140);
    await report(call.token, 50);
    await report(call.resumed, 68);
    expect(await charged(call.scope)).toEqual([2]);
  });

  test("the first session's report never comes: the later one charges from the transfer, once", async () => {
    const call = await backToAgent();
    call.at(300); // long after the runtime stopped retrying the first session's report
    await report(call.resumed, 238);
    expect(await recorded(call)).toBe(49);
    expect(await charged(call.scope)).toEqual([5]); // 49 to 300: 251 seconds
    call.at(310);
    await report(call.token, 50);
    expect(await recorded(call)).toBe(49);
    expect(await charged(call.scope)).toEqual([5]);
  });

  test("a huge claim by either session is held to the answer and the known end", async () => {
    const first = await backToAgent();
    await report(first.token, 14_700);
    expect(await recorded(first)).toBeGreaterThanOrEqual(-2); // the answer, 2 seconds before it connected
    vi.useRealTimers();

    const later = await backToAgent();
    later.at(300);
    await report(later.resumed, 14_700);
    expect(await recorded(later)).toBe(49);
    expect(await charged(later.scope)).toEqual([5]);
  });

  // A transfer Vobiz never confirmed stays "dialing"; past its deadline (49 + 30 + 30 = 109 seconds) it has failed.
  describe.each([
    ["its start report received", true],
    ["its start report lost", false],
  ])("a transfer nobody confirmed, %s", (_name, received) => {
    const asked = [{ type: "handoff_requested" }];
    const setup = async () => {
      const call = await transferred();
      if (received) {
        await start(call.token);
        await withOrg(call.scope.organizationId, (tx) =>
          tx
            .update(calls)
            .set({ connectedAt: new Date(call.connected) })
            .where(eq(calls.id, call.id)),
        ); // the test's clock, not the database's
      }
      return call;
    };
    const failures = async (call: Awaited<ReturnType<typeof setup>>) =>
      ((await rowOf(call.scope, call.id)).events ?? []).filter(
        (e) => e.type === "handoff_failed",
      ).length;

    test("past its deadline the first session's report ends and charges the call, once, with one failed-transfer event", async () => {
      const call = await setup();
      call.at(200);
      const send = () =>
        report(call.token, 50, { outcome: "handoff", events: asked });
      expect((await send()).status).toBe(200);
      const row = await rowOf(call.scope, call.id);
      expect(row.status).toBe("ended");
      expect(row.endedAt).toEqual(new Date(call.connected + 200_000));
      expect(row.transfer).toMatchObject({
        state: "failed",
        reason: "No one from the team took the call in time.",
        first_reported: true,
      });
      expect(await failures(call)).toBe(1);
      expect(await charged(call.scope)).toEqual([received ? 4 : 3]);
      await send(); // repeated
      call.at(260);
      await hangUp(call); // and the hang-up after
      expect(await failures(call)).toBe(1);
      expect(await charged(call.scope)).toEqual([received ? 4 : 3]);
      expect((await rowOf(call.scope, call.id)).endedAt).toEqual(row.endedAt);
    });

    test("before its deadline the call is still handed on: not ended, not charged", async () => {
      const call = await setup();
      call.at(100);
      await report(call.token, 50, { outcome: "handoff", events: asked });
      const row = await rowOf(call.scope, call.id);
      expect(row.status).toBe("in_progress");
      expect(row.transfer).toMatchObject({
        state: "dialing",
        first_reported: true,
      });
      expect(await failures(call)).toBe(0);
      expect(await charged(call.scope)).toEqual([]);
    });

    test("a person who answered keeps the call, even when the first report is late", async () => {
      const call = await setup();
      call.at(60);
      await call.result({ DialAction: "answer" });
      call.at(200);
      await report(call.token, 50, { outcome: "handoff", events: asked });
      const row = await rowOf(call.scope, call.id);
      expect(row.status).toBe("in_progress");
      expect(row.transfer).toMatchObject({ state: "answered" });
      expect(await failures(call)).toBe(0);
      expect(await charged(call.scope)).toEqual([]);
    });

    test("Vobiz's hang-up first: the late report charges once and keeps the end", async () => {
      const call = await setup();
      call.at(150);
      await hangUp(call, "x");
      const before = await rowOf(call.scope, call.id);
      call.at(200);
      await report(call.token, 50, { outcome: "handoff", events: asked });
      await report(call.token, 50, { outcome: "handoff", events: asked });
      const row = await rowOf(call.scope, call.id);
      expect(row.endedAt).toEqual(before.endedAt);
      expect(await failures(call)).toBe(1);
      expect(await charged(call.scope)).toEqual([received ? 3 : 2]);
    });
  });

  test("a transfer already resumed isn't failed again by a late first report", async () => {
    const call = await backToAgent();
    call.at(300);
    await report(call.token, 50, { outcome: "handoff" });
    expect((await rowOf(call.scope, call.id)).status).toBe("in_progress");
    expect(await charged(call.scope)).toEqual([]);
  });

  test("the later session's time limit counts from the first connection, never from the ringing or the placing", async () => {
    // its first session's report received (it found the connection)
    const received = await backToAgent();
    await report(received.token, 50);
    const { connectedAt } = await rowOf(received.scope, received.id);
    received.at(62);
    const body = await (await start(received.resumed)).json();
    expect(body.started_at).toBe(connectedAt!.toISOString());
    vi.useRealTimers();

    // not received (and its start lost): the transfer's request, when it was surely connected
    const waiting = await backToAgent();
    waiting.at(62);
    const unknown = await (await start(waiting.resumed)).json();
    expect(unknown.started_at).toBe(
      new Date(waiting.connected + 49_000).toISOString(),
    );
    expect((await rowOf(waiting.scope, waiting.id)).connectedAt).toBeNull();
    vi.useRealTimers();

    // its start report was received, its end report lost
    const lost = await backToAgent();
    await start(lost.token);
    const first = (await rowOf(lost.scope, lost.id)).connectedAt!;
    lost.at(62);
    expect((await (await start(lost.resumed)).json()).started_at).toBe(
      first.toISOString(),
    );
    vi.useRealTimers();

    // the first session reported without seconds, so the later start is the connection that is charged
    const bare = await backToAgent();
    await report(bare.token);
    bare.at(62);
    const known = await (await start(bare.resumed)).json();
    expect(known.started_at).toBe(
      new Date(bare.connected + 49_000).toISOString(),
    );
    expect((await rowOf(bare.scope, bare.id)).connectedAt).not.toBeNull();
  });

  test("both sessions and the hang-up at the same time: charged once, never more than the call", async () => {
    const call = await backToAgent();
    call.at(130);
    await Promise.all([
      report(call.resumed, 68),
      hangUp(call),
      report(call.token, 50),
    ]);
    expect(await charged(call.scope)).toEqual([2]); // 15 to 130
    const [entry] = await withOrg(call.scope.organizationId, (tx) =>
      tx
        .select()
        .from(creditEntries)
        .where(
          and(
            eq(creditEntries.kind, "call_minutes"),
            eq(creditEntries.key, `call_minutes:${call.id}`),
          ),
        ),
    );
    expect(entry).toBeDefined();
  });
});

/** The test's clock, not the database's: the start report arrived, `at` is when the call connected. */
async function connectedAt(call: Call, at = new Date()) {
  expect((await start(call.token)).status).toBe(200);
  await withOrg(call.scope.organizationId, (tx) =>
    tx.update(calls).set({ connectedAt: at }).where(eq(calls.id, call.id)),
  );
  return at;
}

/** A browser test call's session, started. */
async function browserCall() {
  const { scope, agentId } = await phoneLine();
  const [agent] = await withOrg(scope.organizationId, (tx) =>
    tx.select().from(agents).where(eq(agents.id, agentId)),
  );
  const session: Session = {
    sid: randomUUID(),
    org: scope.organizationId,
    user: scope.userId,
    agent: agentId,
    version: agent!.draftVersionId!,
    exp: Math.floor(Date.now() / 1000) + 3600,
  };
  return {
    scope,
    session,
    startedAt: await startCall(session, { mode: "voice" }),
  };
}

describe("the time limit starts when a phone call connects", () => {
  test("a placed call that rang 90 seconds with a 60-second limit still has its 60 seconds", async () => {
    const line = await phoneLine({ maxSeconds: 60 });
    const { callId } = await placeCall(line.scope, line.agentId, {
      to: PERSON,
      consent: true,
    });
    await setStart(line.scope, callId!, new Date(Date.now() - 90_000)); // placed 90 seconds before it was answered
    const token = await tokenIn(
      await fromVobiz(answer, placed.at(-1)!.answer_url!, {
        CallUUID: randomUUID(),
      }),
    );
    const body = await (await start(token)).json();
    const row = await rowOf(line.scope, callId!);
    expect(body.started_at).toBe(row.connectedAt!.toISOString());
    expect(
      row.connectedAt!.getTime() - row.startedAt.getTime(),
    ).toBeGreaterThanOrEqual(90_000);
    expect(Math.abs(Date.now() - Date.parse(body.started_at))).toBeLessThan(
      5_000,
    );
    wait(30); // a reconnect: still the first connection
    expect(await (await start(token)).json()).toEqual(body);
  });

  test("an incoming call starts from its connection; a browser call is unchanged", async () => {
    const call = await incoming();
    const body = await (await start(call.token)).json();
    const row = await rowOf(call.scope, call.id);
    expect(body.started_at).toBe(row.connectedAt!.toISOString());
    vi.useRealTimers();

    const browser = await browserCall();
    const saved = await rowOf(browser.scope, browser.session.sid);
    expect(browser.startedAt).toEqual(saved.startedAt);
    expect(saved.connectedAt).toBeNull();
  });
});

describe("a slow end report doesn't add a minute", () => {
  test.each([
    [58, [1]],
    [60, [1]],
    [60.001, [2]],
    [61, [2]],
    [0, [1]], // it was connected, so it lasted some time
  ])(
    "a call connected %s seconds, its report processed 75 seconds after: %j minutes",
    async (seconds, minutes) => {
      const call = await incoming();
      const at = await connectedAt(call);
      wait(75);
      expect((await report(call.token, seconds)).status).toBe(200);
      expect(await charged(call.scope)).toEqual(minutes);
      const row = await rowOf(call.scope, call.id);
      expect(row.status).toBe("ended");
      expect(row.endedAt).toEqual(
        new Date(at.getTime() + Math.max(1, Math.floor(seconds * 1000))),
      );
      expect(row.connectedAt).toEqual(at);
    },
  );

  test("repeated reports change nothing", async () => {
    const call = await incoming();
    const at = await connectedAt(call);
    wait(75);
    await report(call.token, 58);
    wait(10);
    await report(call.token, 58);
    await report(call.token, 600);
    expect(await charged(call.scope)).toEqual([1]);
    expect((await rowOf(call.scope, call.id)).endedAt).toEqual(
      new Date(at.getTime() + 58_000),
    );
  });

  test("seconds longer than the time passed end it now; none, or a hang-up first, keep today's end", async () => {
    const soon = await incoming();
    const at = await connectedAt(soon);
    wait(30);
    await report(soon.token, 58);
    expect((await rowOf(soon.scope, soon.id)).endedAt).toEqual(
      new Date(at.getTime() + 30_000),
    );
    expect(await charged(soon.scope)).toEqual([1]);
    vi.useRealTimers();

    const older = await incoming(); // an older runtime: no seconds
    const olderAt = await connectedAt(older);
    wait(75);
    await report(older.token);
    expect((await rowOf(older.scope, older.id)).endedAt).toEqual(
      new Date(olderAt.getTime() + 75_000),
    );
    expect(await charged(older.scope)).toEqual([2]);
    vi.useRealTimers();

    const hung = await incoming();
    await connectedAt(hung);
    wait(61);
    await hangUp(hung, "x");
    const hungUp = await rowOf(hung.scope, hung.id);
    wait(14);
    await report(hung.token, 58);
    expect(await charged(hung.scope)).toEqual([2]);
    expect((await rowOf(hung.scope, hung.id)).endedAt).toEqual(hungUp.endedAt);
  });

  test("a lost start report and a browser call are ended and charged as before", async () => {
    const lost = await incoming();
    wait(75);
    const now = new Date();
    await report(lost.token, 58);
    expect(await rowOf(lost.scope, lost.id)).toMatchObject({
      endedAt: now,
      connectedAt: new Date(now.getTime() - 58_000),
    });
    expect(await charged(lost.scope)).toEqual([1]);
    vi.useRealTimers();

    const { scope, session } = await browserCall();
    wait(75);
    expect(await endCall(session, { ...END, events: [], latency: [] })).toBe(
      true,
    );
    expect((await rowOf(scope, session.sid)).endedAt).toEqual(new Date());
    expect(await charged(scope)).toEqual([]);
  });
});

describe("a repeated answer uses the call's own version", () => {
  /** A newer version of the call's agent goes live, with another call limit (none for undefined). */
  async function newVersion(call: Call, maxSeconds?: number) {
    await withOrg(call.scope.organizationId, async (tx) => {
      const [agent] = await tx
        .select()
        .from(agents)
        .where(eq(agents.id, call.agentId));
      const [old] = await tx
        .select()
        .from(agentVersions)
        .where(eq(agentVersions.id, agent!.deployedVersionId!));
      const [fresh] = await tx
        .insert(agentVersions)
        .values({
          organizationId: call.scope.organizationId,
          agentId: call.agentId,
          number: old!.number + 1,
          state: "approved",
          spec: {
            ...old!.spec,
            call_limit: maxSeconds
              ? { max_seconds: maxSeconds, warn_seconds: 0 }
              : undefined,
          } as never,
          specHash: "second",
          approvedBy: call.scope.userId,
          approvedAt: new Date(),
        })
        .returning({ id: agentVersions.id });
      await tx
        .update(agents)
        .set({ deployedVersionId: fresh!.id })
        .where(eq(agents.id, call.agentId));
    });
  }

  test.each([
    ["shorter", 600],
    ["longer", 9000],
    ["missing", undefined],
  ])(
    "the new version's limit is %s: the token lasts as the first answer's did, and a lost start is charged",
    async (_what, newMax) => {
      for (const received of [true, false]) {
        const call = await incoming({ maxSeconds: 6000 }); // its token lasts 6300 seconds
        await newVersion(call, newMax);
        const again = await tokenIn(
          await fromVobiz(answer, `${PATHS}/answer`, {
            CallUUID: call.uuid,
            From: PERSON,
            To: call.number,
            Direction: "inbound",
          }),
        );
        const second = readSessionToken(again)!;
        expect(second.version).toBe(call.session.version);
        expect(second.exp).toBe(call.session.exp + 2); // answered 2 seconds later
        if (received) await connectedAt({ ...call, token: again });
        wait(61);
        expect((await report(again, 61)).status).toBe(200);
        expect(await charged(call.scope)).toEqual([2]);
        vi.useRealTimers();
      }
    },
  );
});

describe("a hang-up that arrives first ends a connected call at our time", () => {
  test.each(["", "125", "86400", "99999999", "x", "-5"])(
    "incoming, Duration %j: the end is the hang-up's time, the one the charge uses; a late report doesn't move it",
    async (duration) => {
      const call = await incoming();
      const at = await connectedAt(call);
      wait(61);
      const hungUpAt = new Date();
      await hangUp(call, duration);
      const row = await rowOf(call.scope, call.id);
      expect(row.endedAt).toEqual(hungUpAt);
      expect(row.connectedAt).toEqual(at);
      expect(await charged(call.scope)).toEqual([2]); // 61 seconds
      wait(14);
      await report(call.token, 58);
      expect((await rowOf(call.scope, call.id)).endedAt).toEqual(hungUpAt);
      expect(await charged(call.scope)).toEqual([2]);
    },
  );

  test.each(["", "30", "99999999"])(
    "placed, Duration %j: the same",
    async (duration) => {
      const line = await phoneLine();
      const { callId } = await placeCall(line.scope, line.agentId, {
        to: PERSON,
        consent: true,
      });
      await setStart(line.scope, callId!);
      wait(20); // it rings
      const uuid = randomUUID();
      const token = await tokenIn(
        await fromVobiz(answer, placed.at(-1)!.answer_url!, { CallUUID: uuid }),
      );
      const id = readSessionToken(token)!.sid;
      await connectedAt({ ...line, token, id } as unknown as Call);
      wait(61);
      const hungUpAt = new Date();
      await fromVobiz(hangup, placed.at(-1)!.hangup_url!, {
        CallUUID: uuid,
        ...(duration && { Duration: duration }),
      });
      expect((await rowOf(line.scope, id)).endedAt).toEqual(hungUpAt);
      expect(await charged(line.scope)).toEqual([2]);
      wait(14);
      await report(token, 58);
      expect((await rowOf(line.scope, id)).endedAt).toEqual(hungUpAt);
    },
  );
});

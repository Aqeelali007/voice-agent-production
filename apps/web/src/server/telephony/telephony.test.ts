import { randomBytes, randomUUID } from "node:crypto";

import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { POST as answer } from "@/app/api/telephony/vobiz/answer/route";
import { POST as hangup } from "@/app/api/telephony/vobiz/hangup/route";
import { db } from "@/db";
import {
  agents,
  agentVersions,
  members,
  auditLogs,
  calls,
  phoneNumbers,
  telephonyAccounts,
  telephonyCredentials,
  users,
} from "@/db/schema";
import { archiveAgent, createAgent } from "@/server/agents/agents";
import { endCall, startCall } from "@/server/calls/calls";
import { startingOrganization } from "@/server/organizations";
import { readSessionToken } from "@/server/runtime/session";
import {
  addPhoneNumber,
  agentPhoneNumbers,
  assignPhoneNumber,
  connectVobiz,
  disconnectVobiz,
  getPhoneLine,
  removePhoneNumber,
  routeNumber,
  routingReady,
  telephonyProblem,
} from "@/server/telephony/telephony";
import {
  escapeXml,
  maskCaller,
  signCallback,
  streamXml,
  toE164,
  verifySignature,
} from "@/server/telephony/vobiz";
import { type OrgScope, withOrg } from "@/server/tenancy";

// Vobiz is simulated: its callbacks are built and signed here like it signs them; nothing leaves the test.

const BASE = "https://app.example.com";
const ANSWER = `${BASE}/api/telephony/vobiz/answer`;
const HANGUP = `${BASE}/api/telephony/vobiz/hangup`;
const TOKEN = "vobiz-test-token-0123456789abcdef";
const CALLER = "+919848012345";

let logs: string[] = [];
/** Vobiz's numbers API, simulated: the connected account owns every number it's asked about. */
const ownsEveryNumber = vi.fn(async (url: string) =>
  Response.json({ items: [{ e164: new URL(url).searchParams.get("search") }] }),
);

beforeEach(() => {
  vi.stubEnv("PUBLIC_BASE_URL", BASE);
  vi.stubEnv("RUNTIME_PUBLIC_URL", "https://voice.example.com/");
  vi.stubEnv("RUNTIME_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv("CREDENTIALS_KEY", randomBytes(32).toString("base64"));
  vi.stubGlobal("fetch", ownsEveryNumber);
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

async function newScope(name = "Asha"): Promise<OrgScope> {
  const [user] = await db
    .insert(users)
    .values({ name, email: `${randomUUID()}@example.com` })
    .returning({ id: users.id });
  return { userId: user!.id, ...(await startingOrganization(user!.id)) };
}

let numberSeq = 0;
const freshNumber = () =>
  `+9180${String(40_000_000 + ++numberSeq).padStart(8, "0")}`;

/** A workspace with a connected Vobiz account, one number, and an agent on it (online unless said). */
async function phoneLine({
  online = true,
  maxSeconds,
}: { online?: boolean; maxSeconds?: number } = {}) {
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
    const spec = maxSeconds
      ? ({ call_limit: { max_seconds: maxSeconds, warn_seconds: 0 } } as never)
      : null;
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
  return { scope, agentId, version, number, numberId: numbers[0]!.id };
}

function callback(
  url: string,
  fields: Record<string, string>,
  headers: Record<string, string> = signCallback(url, TOKEN, randomNonce()),
  requestUrl = "http://internal:3000/api/telephony/vobiz/answer",
) {
  return new Request(requestUrl, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      ...headers,
    },
    body: new URLSearchParams(fields).toString(),
  });
}
const randomNonce = () =>
  String(randomBytes(8).readBigUInt64BE()).padStart(20, "0");
const inbound = (to: string, uuid = randomUUID()) => ({
  CallUUID: uuid,
  From: CALLER,
  To: to,
  Direction: "inbound",
  CallStatus: "ringing",
  CallerName: "<ignored>",
});
const HANGUP_BODY =
  '<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>';

describe("Vobiz signatures", () => {
  const nonce = "12345678901234567890";
  const headers = (h: Record<string, string>) => new Headers(h);

  test("a V3 signature over the base URL and nonce is accepted", () => {
    const { "x-vobiz-signature-v3": v3, "x-vobiz-signature-v3-nonce": n } =
      signCallback(ANSWER, TOKEN, nonce);
    expect(
      verifySignature(
        headers({
          "x-vobiz-signature-v3": v3,
          "x-vobiz-signature-v3-nonce": n,
        }),
        ANSWER,
        TOKEN,
      ),
    ).toBe(true);
  });

  test("a V2 signature is accepted when V3 is absent", () => {
    const { "x-vobiz-signature-v2": v2, "x-vobiz-signature-v2-nonce": n } =
      signCallback(ANSWER, TOKEN, nonce);
    expect(
      verifySignature(
        headers({
          "x-vobiz-signature-v2": v2,
          "x-vobiz-signature-v2-nonce": n,
        }),
        ANSWER,
        TOKEN,
      ),
    ).toBe(true);
  });

  test("the wrong token, another base URL, a changed nonce or missing headers are refused", () => {
    const signed = headers(signCallback(ANSWER, TOKEN, nonce));
    expect(verifySignature(signed, ANSWER, "another-token")).toBe(false);
    expect(
      verifySignature(signed, `${BASE}/api/telephony/vobiz/hangup`, TOKEN),
    ).toBe(false);
    expect(verifySignature(signed, `${ANSWER}?x=1`, TOKEN)).toBe(false);
    const changed = headers({
      ...signCallback(ANSWER, TOKEN, nonce),
      "x-vobiz-signature-v3-nonce": "1",
    });
    expect(verifySignature(changed, ANSWER, TOKEN)).toBe(false);
    expect(verifySignature(headers({}), ANSWER, TOKEN)).toBe(false);
    expect(
      verifySignature(
        headers({ "x-vobiz-signature-v3": "abc" }),
        ANSWER,
        TOKEN,
      ),
    ).toBe(false);
    expect(verifySignature(signed, ANSWER, "")).toBe(false);
  });
});

describe("numbers and XML", () => {
  test("numbers become E.164; the caller keeps only its last 4 digits", () => {
    expect(toE164("+91 80481 23456")).toBe("+918048123456");
    expect(toE164("918048123456")).toBe("+918048123456");
    expect(toE164("(415) 555-1234")).toBe("+4155551234");
    expect(toE164("12345")).toBeUndefined();
    expect(toE164("+0123456789")).toBeUndefined();
    expect(toE164("call me")).toBeUndefined();
    expect(maskCaller("+919848012345")).toBe("••••2345");
    expect(maskCaller("anonymous")).toBeNull();
  });

  test("the stream XML escapes its URL and sets Vobiz's attributes as strings", () => {
    expect(escapeXml(`a&b<c>"d'`)).toBe("a&amp;b&lt;c&gt;&quot;d&apos;");
    expect(streamXml("wss://v.example.com/vobiz/ws?token=a.b&x=<y>")).toBe(
      '<?xml version="1.0" encoding="UTF-8"?><Response><Stream bidirectional="true" keepCallAlive="true" contentType="audio/x-l16;rate=16000">wss://v.example.com/vobiz/ws?token=a.b&amp;x=&lt;y&gt;</Stream></Response>',
    );
  });

  test("missing settings are named in plain words", () => {
    vi.stubEnv("PUBLIC_BASE_URL", "not a url");
    vi.stubEnv("RUNTIME_PUBLIC_URL", "ftp://voice.example.com");
    expect(telephonyProblem()).toMatch(/PUBLIC_BASE_URL.*RUNTIME_PUBLIC_URL/);
    vi.stubEnv("PUBLIC_BASE_URL", BASE);
    vi.stubEnv("RUNTIME_PUBLIC_URL", "wss://voice.example.com");
    expect(telephonyProblem()).toBeUndefined();
  });
});

describe("answering a call", () => {
  test("a signed call to a live agent's number streams to the runtime with a phone session", async () => {
    const { scope, agentId, version, number } = await phoneLine({
      maxSeconds: 7200,
    });
    const uuid = randomUUID();

    const response = await answer(callback(ANSWER, inbound(number, uuid)));

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/application\/xml/);
    const body = await response.text();
    const match = body.match(
      /^<\?xml version="1.0" encoding="UTF-8"\?><Response><Stream bidirectional="true" keepCallAlive="true" contentType="audio\/x-l16;rate=16000">wss:\/\/voice\.example\.com\/vobiz\/ws\?token=([A-Za-z0-9_.-]+)<\/Stream><\/Response>$/,
    );
    expect(match).not.toBeNull();
    const session = readSessionToken(match![1]);
    expect(session).toMatchObject({
      org: scope.organizationId,
      user: scope.userId, // who connected the account
      agent: agentId,
      version,
      channel: "phone",
    });
    expect(session!.call).toBe(session!.sid);
    const ttl = session!.exp - Date.now() / 1000;
    expect(ttl).toBeGreaterThan(7200 + 290); // the call limit plus five minutes
    expect(ttl).toBeLessThan(7200 + 310);

    const [row] = await withOrg(scope.organizationId, (tx) =>
      tx.select().from(calls).where(eq(calls.id, session!.sid)),
    );
    expect(row).toMatchObject({
      channel: "phone",
      direction: "inbound",
      mode: "voice",
      caller: "••••2345",
      providerCallId: uuid,
      userId: null,
      status: "in_progress",
      agentId,
      versionId: version,
    });
    expect(logs.join("\n")).not.toContain("9848012345");
    expect(logs.join("\n")).not.toContain(number);
    expect(logs.join("\n")).not.toContain(TOKEN);
  });

  test("without a call limit the session lasts Vobiz's 4 hours plus 5 minutes, on a retry too", async () => {
    const { number } = await phoneLine();
    const fields = inbound(number);
    vi.useFakeTimers({ toFake: ["Date"] }); // the clock stands still
    for (let i = 0; i < 2; i++) {
      const body = await (await answer(callback(ANSWER, fields))).text();
      const session = readSessionToken(body.match(/token=([^<]+)</)![1]);
      expect(session!.exp).toBe(Math.floor(Date.now() / 1000) + 14_700);
    }
  });

  test("a replayed request (the same nonce) is refused; Vobiz asking again re-answers only until the runtime connects", async () => {
    const { scope, number } = await phoneLine();
    const fields = inbound(number);
    const signed = signCallback(ANSWER, TOKEN, randomNonce());

    const first = await (await answer(callback(ANSWER, fields, signed))).text();
    expect(first).toContain("<Stream");
    const replay = await answer(callback(ANSWER, fields, signed));
    expect(replay.status).toBe(403); // a captured request can't be played again
    expect(await replay.text()).toBe("");

    // A retry (its own nonce) before the runtime connected: the same call, a fresh token.
    const again = await (await answer(callback(ANSWER, fields))).text();
    const session = readSessionToken(again.match(/token=([^<]+)</)![1])!;
    expect(session.sid).toBe(
      readSessionToken(first.match(/token=([^<]+)</)![1])!.sid,
    );
    await startCall(session, { mode: "voice", channel: "phone" });
    expect(await (await answer(callback(ANSWER, fields))).text()).toBe(
      HANGUP_BODY,
    );
    const rows = await withOrg(scope.organizationId, (tx) =>
      tx.select().from(calls).where(eq(calls.providerCallId, fields.CallUUID)),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.connectedAt).not.toBeNull();
  });

  test("unverifiable requests get 403 with no body, whatever the reason", async () => {
    const { number } = await phoneLine();
    const refused = async (request: Request) => {
      const response = await answer(request);
      expect(response.status).toBe(403);
      expect(await response.text()).toBe("");
    };
    await refused(
      callback(
        ANSWER,
        inbound(number),
        signCallback(ANSWER, "wrong-token", randomNonce()),
      ),
    );
    await refused(callback(ANSWER, inbound(number), {})); // unsigned
    // Signed for the address the request came to (its Host): we sign-check only our configured address.
    await refused(
      callback(
        ANSWER,
        inbound(number),
        signCallback(
          "http://internal:3000/api/telephony/vobiz/answer",
          TOKEN,
          randomNonce(),
        ),
      ),
    );
    await refused(callback(ANSWER, inbound(freshNumber()))); // a number nobody connected
    await refused(callback(ANSWER, { ...inbound(number), To: "" }));
  });

  test("a number without an agent, or with an offline agent, hangs up", async () => {
    const { scope, agentId, number } = await phoneLine({ online: false });
    expect(await (await answer(callback(ANSWER, inbound(number)))).text()).toBe(
      HANGUP_BODY,
    );

    await assignPhoneNumber(scope, agentId, null);
    await withOrg(scope.organizationId, (tx) =>
      tx.update(agents).set({ status: "ONLINE" }).where(eq(agents.id, agentId)),
    );
    expect(await (await answer(callback(ANSWER, inbound(number)))).text()).toBe(
      HANGUP_BODY,
    );
    expect(
      await withOrg(scope.organizationId, (tx) => tx.select().from(calls)),
    ).toEqual([]);
  });

  test("an outgoing-call callback or a missing call id hangs up", async () => {
    const { number } = await phoneLine();
    expect(
      await (
        await answer(
          callback(ANSWER, { ...inbound(number), Direction: "outbound" }),
        )
      ).text(),
    ).toBe(HANGUP_BODY);
    expect(
      await (
        await answer(callback(ANSWER, { ...inbound(number), CallUUID: "" }))
      ).text(),
    ).toBe(HANGUP_BODY);
  });

  test("without the phone line's settings it hangs up", async () => {
    const { number } = await phoneLine();
    vi.stubEnv("RUNTIME_PUBLIC_URL", "not a url");
    expect(await (await answer(callback(ANSWER, inbound(number)))).text()).toBe(
      HANGUP_BODY,
    );
  });

  test("an oversized body is refused before it's read", async () => {
    const response = await answer(
      new Request("http://internal/api/telephony/vobiz/answer", {
        method: "POST",
        body: "x=".padEnd(20_000, "y"),
      }),
    );
    expect(response.status).toBe(413);
  });
});

describe("the call's end", () => {
  async function answered() {
    const line = await phoneLine();
    const uuid = randomUUID();
    const body = await (
      await answer(callback(ANSWER, inbound(line.number, uuid)))
    ).text();
    const session = readSessionToken(body.match(/token=([^<]+)</)![1])!;
    return { ...line, uuid, session };
  }
  const END = {
    status: "ended" as const,
    language: "en-IN",
    outcome: "ended" as const,
    collected: {},
    events: [{ type: "heard", text: "hello" }],
    latency: [],
    failure_reason: null,
  };

  test("the runtime's start report keeps the answered row; its end report completes it", async () => {
    const { scope, session } = await answered();
    expect(await startCall(session, { mode: "voice" })).toBeNull(); // a phone token must say "phone"
    const started = await startCall(session, {
      mode: "voice",
      channel: "phone",
    });
    const [connected] = await withOrg(scope.organizationId, (tx) =>
      tx.select().from(calls).where(eq(calls.id, session.sid)),
    );
    expect(started).toEqual(connected!.connectedAt); // the time limit starts at the connection, not the answer
    expect(await endCall(session, END)).toBe(true);
    expect(await endCall(session, END)).toBe(false); // once

    const [row] = await withOrg(scope.organizationId, (tx) =>
      tx.select().from(calls).where(eq(calls.id, session.sid)),
    );
    expect(row).toMatchObject({
      channel: "phone",
      status: "ended",
      userId: null,
      caller: "••••2345",
    });
    expect(row!.events).toHaveLength(1);
  });

  test("Vobiz's hangup ends it (at our time, not its duration) once, and the runtime's later report still lands", async () => {
    const { scope, session, uuid, number } = await answered();
    await startCall(session, { mode: "voice", channel: "phone" }); // without a connection, its end is our own clock
    const fields = {
      CallUUID: uuid,
      To: number,
      From: CALLER,
      Duration: "125",
      Status: "completed",
    };

    const first = await hangup(
      callback(HANGUP, fields, signCallback(HANGUP, TOKEN, randomNonce())),
    );
    expect(first.status).toBe(200);
    const [ended] = await withOrg(scope.organizationId, (tx) =>
      tx.select().from(calls).where(eq(calls.id, session.sid)),
    );
    expect(ended!.status).toBe("ended");
    // our clock, whatever Duration says (it isn't read)
    expect(Math.abs(ended!.endedAt!.getTime() - Date.now())).toBeLessThan(
      60_000,
    );

    await hangup(
      callback(
        HANGUP,
        { ...fields, Duration: "999" },
        signCallback(HANGUP, TOKEN, randomNonce()),
      ),
    );
    const [again] = await withOrg(scope.organizationId, (tx) =>
      tx.select().from(calls).where(eq(calls.id, session.sid)),
    );
    expect(again!.endedAt).toEqual(ended!.endedAt); // repeats change nothing

    expect(await endCall(session, END)).toBe(true);
    expect(await endCall(session, END)).toBe(false);
  });

  test("an unsigned hangup or one signed for the answer URL is refused", async () => {
    const { uuid, number } = await answered();
    const fields = { CallUUID: uuid, To: number, Duration: "5" };
    expect((await hangup(callback(HANGUP, fields, {}))).status).toBe(403);
    expect(
      (
        await hangup(
          callback(HANGUP, fields, signCallback(ANSWER, TOKEN, randomNonce())),
        )
      ).status,
    ).toBe(403);
  });
});

describe("the workspace's phone line", () => {
  test("the token is sealed, never returned, listed, logged or audited", async () => {
    const scope = await newScope();
    expect(
      await connectVobiz(scope, { authId: "MA_SECRET1", authToken: TOKEN }),
    ).toEqual({});

    const line = await getPhoneLine(scope);
    expect(JSON.stringify(line)).not.toContain(TOKEN);
    expect(line.account?.authId).toBe("MA_SECRET1");
    const stored = await withOrg(scope.organizationId, (tx) =>
      tx.select().from(telephonyCredentials),
    );
    expect(stored).toHaveLength(1);
    expect(stored[0]!.secret).not.toContain(TOKEN);
    const accounts = await withOrg(scope.organizationId, (tx) =>
      tx.select().from(telephonyAccounts),
    );
    expect(JSON.stringify(accounts)).not.toContain(TOKEN);

    // Replacing the auth id needs the token again; keeping it doesn't.
    expect(await connectVobiz(scope, { authId: "MA_OTHER01" })).toEqual({
      error: expect.stringMatching(/Auth Token/),
    });
    expect(
      await connectVobiz(scope, { authId: "MA_SECRET1", authToken: "" }),
    ).toEqual({});

    expect(await disconnectVobiz(scope)).toEqual({});
    const audits = await withOrg(scope.organizationId, (tx) =>
      tx.select().from(auditLogs),
    );
    expect(audits.map((a) => a.action)).toEqual(
      expect.arrayContaining(["telephony.connected", "telephony.disconnected"]),
    );
    expect(
      audits.find((a) => a.action === "telephony.connected")!.data,
    ).toEqual({ provider: "vobiz", secretChanged: true });
    expect(JSON.stringify(audits)).not.toContain(TOKEN);
    expect(logs.join("\n")).not.toContain(TOKEN);
    expect(
      await withOrg(scope.organizationId, (tx) =>
        tx.select().from(telephonyCredentials),
      ),
    ).toEqual([]);
  });

  test("only owners and admins change it", async () => {
    const owner = await newScope();
    const member = { ...owner, role: "member" };
    const refused = { error: expect.stringMatching(/owners and admins/) };
    expect(
      await connectVobiz(member, { authId: "MA_TEST01", authToken: TOKEN }),
    ).toEqual(refused);
    expect(await addPhoneNumber(member, freshNumber())).toEqual(refused);
    expect(await disconnectVobiz(member)).toEqual(refused);
    expect(await removePhoneNumber(member, randomUUID())).toEqual(refused);
  });

  test("numbers are checked, need the account, and belong to one workspace", async () => {
    const a = await newScope("A");
    const b = await newScope("B");
    const number = freshNumber();
    expect(await addPhoneNumber(a, number)).toEqual({
      error: "Connect the Vobiz account first.",
    });
    await connectVobiz(a, { authId: "MA_AAAA01", authToken: TOKEN });
    await connectVobiz(b, { authId: "MA_BBBB01", authToken: "b-token" });

    expect(await addPhoneNumber(a, "12345")).toEqual({
      error: expect.stringMatching(/country code/),
    });
    expect(await addPhoneNumber(a, number)).toEqual({});
    // Here or in another workspace: the same words, so nobody learns which numbers others serve.
    const here = await addPhoneNumber(a, number);
    const elsewhere = await addPhoneNumber(b, number);
    expect(here).toEqual({ error: expect.stringMatching(/already in use/) });
    expect(elsewhere).toEqual(here);
    expect((await getPhoneLine(b)).numbers).toEqual([]);
  });

  test("a number is added only once Vobiz confirms the connected account owns it", async () => {
    const scope = await newScope();
    await connectVobiz(scope, { authId: "MA_OWN01", authToken: TOKEN });
    const number = freshNumber();
    ownsEveryNumber.mockClear();

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ items: [{ e164: "+919999999999" }] })),
    );
    expect(await addPhoneNumber(scope, number)).toEqual({
      error: "This number isn't on the connected Vobiz account.",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 500 })),
    );
    expect((await addPhoneNumber(scope, number)).error).toMatch(
      /couldn't be reached/,
    );
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new TypeError("fetch failed")),
    );
    expect((await addPhoneNumber(scope, number)).error).toMatch(
      /couldn't be reached/,
    );
    expect((await getPhoneLine(scope)).numbers).toEqual([]); // fails closed

    vi.stubGlobal("fetch", ownsEveryNumber);
    expect(await addPhoneNumber(scope, number)).toEqual({});
    const [url, init] = ownsEveryNumber.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe(
      `https://api.vobiz.ai/api/v1/Account/MA_OWN01/numbers?search=${encodeURIComponent(number)}&per_page=25`,
    );
    expect(init.headers).toMatchObject({
      "X-Auth-ID": "MA_OWN01",
      "X-Auth-Token": TOKEN,
    });
  });

  test("an agent goes on a number only with a version in use that a current owner or admin approved", async () => {
    const { scope, agentId, version } = await phoneLine();
    const { numbers } = await getPhoneLine(scope);
    const numberId = numbers[0]!.id;
    await assignPhoneNumber(scope, agentId, null);
    const approvedBy = (userId: string) =>
      withOrg(scope.organizationId, (tx) =>
        tx
          .update(agentVersions)
          .set({ approvedBy: userId })
          .where(eq(agentVersions.id, version)),
      );
    const blocked = {
      error: expect.stringMatching(
        /approved by someone who isn't an owner or admin.*approve a version yourself/,
      ),
    };

    // Approved by a member (any hand-off number, while the agent had no number).
    const [member] = await db
      .insert(users)
      .values({ name: "Ravi", email: `${randomUUID()}@example.com` })
      .returning({ id: users.id });
    await db.insert(members).values({
      organizationId: scope.organizationId,
      userId: member!.id,
      role: "member",
      createdAt: new Date(),
    });
    await approvedBy(member!.id);
    expect(await assignPhoneNumber(scope, agentId, numberId)).toEqual(blocked);
    expect((await getPhoneLine(scope)).numbers[0]!.agentId).toBeNull();

    // An approver who has left the workspace or whose account is gone.
    await approvedBy(randomUUID());
    expect(await assignPhoneNumber(scope, agentId, numberId)).toEqual(blocked);

    // The owner approves it again: allowed, and the picker shows what will be dialled.
    await approvedBy(scope.userId);
    expect(await assignPhoneNumber(scope, agentId, numberId)).toEqual({});
    expect((await agentPhoneNumbers(scope, agentId)).inUse).toEqual({
      version: 1,
      transfersTo: null, // this fixture's spec has no hand-off
    });
    // Taking it off a number is never blocked.
    await approvedBy(member!.id);
    expect(await assignPhoneNumber(scope, agentId, null)).toEqual({});
  });

  test("only owners and admins put an agent on a number; two picking one number at once can't both get it", async () => {
    const { scope, numberId } = await phoneLine();
    const member = { ...scope, role: "member" };
    const second = await createAgent(scope);
    expect(await assignPhoneNumber(member, second, null)).toEqual({
      error: expect.stringMatching(/owners and admins/),
    });

    await assignPhoneNumber(
      scope,
      (await getPhoneLine(scope)).numbers[0]!.agentId!,
      null,
    );
    const third = await createAgent(scope);
    const results = await Promise.all([
      assignPhoneNumber(scope, second, numberId),
      assignPhoneNumber(scope, third, numberId),
    ]);
    expect(results.filter((r) => !r.error)).toHaveLength(1);
    expect(results.find((r) => r.error)).toEqual({
      error: expect.stringMatching(/Another agent/),
    });
  });

  test("a number serves one agent, an agent one number, and another workspace's can't be assigned", async () => {
    const { scope, agentId, numberId } = await phoneLine();
    const second = await createAgent(scope);
    expect(await assignPhoneNumber(scope, second, numberId)).toEqual({
      error: expect.stringMatching(/Another agent/),
    });

    await addPhoneNumber(scope, freshNumber());
    const other = (await getPhoneLine(scope)).numbers.find(
      (n) => n.id !== numberId,
    )!;
    expect(await assignPhoneNumber(scope, agentId, other.id)).toEqual({});
    const mine = await agentPhoneNumbers(scope, agentId);
    expect(mine.assigned?.id).toBe(other.id);
    expect(mine.numbers.find((n) => n.id === numberId)!.agentId).toBeNull(); // the earlier one is free again

    const elsewhere = await phoneLine();
    expect(await assignPhoneNumber(scope, agentId, elsewhere.numberId)).toEqual(
      { error: "This number isn't in this workspace." },
    );
    expect(await assignPhoneNumber(scope, elsewhere.agentId, other.id)).toEqual(
      { error: "This agent doesn't exist." },
    );
    expect(await removePhoneNumber(scope, elsewhere.numberId)).toEqual({
      error: "This number isn't in this workspace.",
    });
  });

  test("deleting or archiving the agent frees its number", async () => {
    const { scope, agentId, numberId } = await phoneLine();
    await withOrg(scope.organizationId, (tx) =>
      tx.delete(agents).where(eq(agents.id, agentId)),
    );
    expect(
      (await getPhoneLine(scope)).numbers.find((n) => n.id === numberId)!
        .agentId,
    ).toBeNull();

    const archived = await phoneLine({ online: false });
    expect(await archiveAgent(archived.scope, archived.agentId)).toEqual({
      ok: true,
    });
    expect((await getPhoneLine(archived.scope)).numbers[0]!.agentId).toBeNull();
    expect(
      await assignPhoneNumber(
        archived.scope,
        archived.agentId,
        archived.numberId,
      ),
    ).toEqual({
      error: "This agent doesn't exist.",
    });
  });
});

describe("tenant isolation of the phone line", () => {
  test("the new tables show nothing without a scope and only the workspace's own rows within one", async () => {
    const a = await phoneLine();
    const b = await phoneLine();
    for (const table of [telephonyAccounts, telephonyCredentials, phoneNumbers])
      expect(await db.select().from(table)).toEqual([]);
    const seen = await withOrg(a.scope.organizationId, (tx) =>
      tx.select().from(phoneNumbers),
    );
    expect(seen.map((n) => n.number)).toEqual([a.number]);
    await expect(
      withOrg(a.scope.organizationId, (tx) =>
        tx.insert(phoneNumbers).values({
          organizationId: b.scope.organizationId,
          accountId: randomUUID(),
          number: freshNumber(),
        }),
      ),
    ).rejects.toThrow();
  });

  test("routing answers only which workspace, number and agent take a number", async () => {
    const { scope, agentId, numberId, number } = await phoneLine();

    expect(await routeNumber(number)).toEqual({
      organization_id: scope.organizationId,
      phone_number_id: numberId,
      agent_id: agentId,
    });
    expect(await routeNumber(freshNumber())).toBeUndefined();
    const result = await db.execute<{ shape: string }>(
      sql`select pg_get_function_result('route_phone_number(text)'::regprocedure) as shape`,
    );
    expect(result.rows[0]!.shape).toBe(
      "TABLE(organization_id uuid, phone_number_id uuid, agent_id uuid)",
    );
    expect(await db.select().from(phoneNumbers)).toEqual([]); // the tables stay closed
    expect(await routingReady()).toBe(true);
  });

  test("owned by a role that row-level security applies to, routing finds nothing and says it isn't ready", async () => {
    const { number } = await phoneLine();
    const asSuperuser = async (statement: string) => {
      await db.execute(sql.raw("reset role"));
      await db.execute(sql.raw(statement));
      await db.execute(sql.raw("set role app"));
    };
    try {
      await asSuperuser("alter function route_phone_number(text) owner to app"); // as production's migrations leave it
      expect(await routeNumber(number)).toBeUndefined();
      expect(await routingReady()).toBe(false);
    } finally {
      await asSuperuser(
        "alter function route_phone_number(text) owner to postgres",
      );
      await asSuperuser(
        "grant execute on function route_phone_number(text) to app",
      );
    }
    expect(await routingReady()).toBe(true);
  });
});

import { createHmac, randomBytes, randomUUID } from "node:crypto";

import { eq, sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { POST as reportStart } from "@/app/api/runtime/call/route";
import { POST as answer } from "@/app/api/telephony/vobiz/answer/route";
import { POST as hangupRoute } from "@/app/api/telephony/vobiz/hangup/route";
import { POST as kycRoute } from "@/app/api/telephony/vobiz/kyc/route";
import { db } from "@/db";
import {
  agents,
  agentVersions,
  auditLogs,
  calls,
  creditEntries,
  phoneNumbers,
  telephonyAccounts,
  telephonyCredentials,
  users,
} from "@/db/schema";
import { numberMonthlyPaise } from "@/env";
import { createAgent } from "@/server/agents/agents";
import {
  addCredits,
  creditBalance,
  spendCredits,
  spendCreditsUpTo,
} from "@/server/billing/credits";
import { endCall } from "@/server/calls/calls";
import { runtimeSession } from "@/server/runtime/http";
import { readSessionToken } from "@/server/runtime/session";
import {
  billedMinutes,
  chargeCallMinutes,
} from "@/server/telephony/call-minutes";
import { placeCall } from "@/server/telephony/outbound";
import { openSecret } from "@/server/integrations/secrets";
import { startingOrganization } from "@/server/organizations";
import {
  buyNumber,
  confirmKyc,
  findNumbers,
  numbersProblem,
  refreshKyc,
  releaseManagedNumber,
  renewDueNumbers,
  retryNumberSetup,
  startNumberSetup,
} from "@/server/telephony/numbers";
import {
  addPhoneNumber,
  assignPhoneNumber,
  connectVobiz,
  disconnectVobiz,
  getPhoneLine,
  removePhoneNumber,
} from "@/server/telephony/telephony";
import { signCallback } from "@/server/telephony/vobiz";
import { type OrgScope, withOrg } from "@/server/tenancy";

// Vobiz is simulated end to end (fetch is stubbed): our parent account, its numbers (our stock, which the admin
// buys in Vobiz's portal), sub-accounts, KYC, assigning numbers to sub-accounts and taking them back, and wiring.
// Nothing leaves the test.

const BASE = "https://app.example.com";
const ANSWER = `${BASE}/api/telephony/vobiz/answer`;
const PARENT = "MA_PARENT01";
const PARENT_TOKEN = "parent-token-0123456789abcdef";
const SUB_TOKEN = "sub-token-0123456789abcdef";
const PRICE = 12_000; // NUMBER_MONTHLY_PRICE_PAISE: ₹120 a month

let vobiz: ReturnType<typeof fakeVobiz>;
let logs: string[] = [];

function fakeVobiz() {
  const state = {
    calls: [] as {
      method: string;
      path: string;
      body?: Record<string, unknown>;
    }[],
    fail: new Set<string>(),
    kyc: { overall_status: "pending", kyc_calls_blocked: true } as Record<
      string,
      unknown
    >, // the sub-account's KYC status, as Vobiz reports it
    kycHttp: 200,
    seq: 0,
    // The parent's numbers and who holds each: the parent itself (in stock) or a sub-account.
    owners: new Map<string, string>(),
    status: new Map<string, string>(), // a number's Vobiz status, when not "active"
    noTotal: false, // the numbers list leaves out its total
    plusless: false, // Vobiz writes numbers as "9180…", without the "+"
    ownerField: "account_id", // the field naming a number's owner
    blankParent: false, // as live (2026-11-26): the parent's own, unassigned numbers have account_id ""
    trial: new Set<string>(), // a trial account's lent trial number(s), listed with is_trial_number: true
    hidden: new Set<string>(), // numbers Vobiz's list leaves out, whoever holds them
    placing: async (): Promise<Response> =>
      Response.json({ request_uuid: randomUUID() }, { status: 201 }), // how Vobiz answers a placed call
  };
  const json = (body: unknown, status = 200) => Response.json(body, { status });
  const fetch = vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    // The sub-account places the agent's calls with its own token (outbound.ts).
    if (
      headers.get("x-auth-token") === SUB_TOKEN &&
      /^\/api\/v1\/Account\/SA_\w+\/Call\/$/.test(url.pathname)
    ) {
      state.calls.push({
        method,
        path: url.pathname,
        body: JSON.parse(String(init!.body)),
      });
      return state.placing();
    }
    if (
      headers.get("x-auth-id") !== PARENT ||
      headers.get("x-auth-token") !== PARENT_TOKEN
    )
      return json({ error: "unauthorized" }, 401);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const path = decodeURIComponent(url.pathname.replace("/api/v1", ""));
    state.calls.push({ method, path, body });
    const failed = (what: string) =>
      state.fail.has(what) && json({ error: what }, 500);
    let m: RegExpMatchArray | null;
    if (method === "POST" && path === `/accounts/${PARENT}/sub-accounts/`)
      return (
        failed("sub") ||
        json(
          {
            sub_account: { name: body.name },
            auth_credentials: {
              auth_id: `SA_TEST${++state.seq}`,
              auth_token: SUB_TOKEN,
            },
          },
          201,
        )
      );
    if (method === "POST" && path === `/Account/${PARENT}/Application/`)
      return failed("app") || json({ app_id: `app-${++state.seq}` });
    if (
      method === "POST" &&
      (m = path.match(/^\/sub-accounts\/(\w+)\/kyc-sessions$/))
    ) {
      const id = `kyc-${++state.seq}`;
      return json({
        session_id: id,
        status: "link_ready",
        widget_url: `https://kyc.vobiz.ai/verify?token=${id}`,
      });
    }
    if (
      method === "GET" &&
      (m = path.match(/^\/sub-accounts\/(\w+)\/kyc\/status$/))
    )
      return state.kycHttp === 200
        ? json({
            sub_account_id: m[1],
            kyc_mode: "customer_use",
            business_type: "individual",
            verifications: { pan: { status: "verified", value: "ABCDE1234F" } },
            ...state.kyc,
          })
        : json({ error: "kyc" }, state.kycHttp);
    if (method === "GET" && path === `/Account/${PARENT}/numbers`) {
      if (state.fail.has("odd_list")) return json({ numbers: [] });
      const search = url.searchParams.get("search") ?? "";
      const page = Number(url.searchParams.get("page") ?? 1);
      const perPage = Number(url.searchParams.get("per_page") ?? 25);
      // Fails only the one-number lookup (who holds it), not the stock list.
      if (state.fail.has("owner_lookup") && perPage === 25)
        return json({ error: "x" }, 500);
      const matches = [...state.owners].filter(
        ([e164]) => e164.slice(1).includes(search) && !state.hidden.has(e164),
      );
      return json({
        items: matches
          .slice((page - 1) * perPage, page * perPage)
          .map(([e164, owner]) => ({
            id: randomUUID(),
            [state.ownerField]:
              state.blankParent && owner === PARENT ? "" : owner,
            e164: state.plusless ? e164.slice(1) : e164,
            country: "IN",
            status: state.status.get(e164) ?? "active",
            is_trial_number: state.trial.has(e164),
            monthly_fee: 300,
            currency: "INR",
            source: "purchased",
          })),
        page,
        per_page: perPage,
        ...(state.noTotal ? {} : { total: matches.length }),
      });
    }
    if (
      (m = path.match(
        /^\/account\/MA_PARENT01\/numbers\/(.+)\/assign-subaccount$/,
      ))
    ) {
      const e164 = m[1]!;
      const owner = state.owners.get(e164);
      if (method === "POST") {
        if (state.fail.has("assign_refused") || !owner)
          return json(
            { error: "not_found", message: "number or sub-account not found" },
            404,
          );
        if (state.fail.has("assign")) return json({ error: "assign" }, 500);
        if (owner !== PARENT) return json({ error: "already_assigned" }, 409);
        state.owners.set(e164, String(body.sub_account_id));
        if (state.fail.has("assign_lost")) return json({ error: "x" }, 502); // assigned, but the reply never came
        return new Response(null, { status: 204 });
      }
      if (method === "DELETE") {
        if (state.fail.has("cool_off"))
          return json(
            {
              error: "did_cool_off_in_effect",
              cool_off_until: "2026-12-09T10:00:00Z",
              cool_off_remaining_seconds: 1209600,
            },
            409,
          );
        if (state.fail.has("unassign")) return json({ error: "x" }, 500);
        if (state.fail.has("unassign404") || !owner)
          return json({ error: "not_found" }, 404);
        state.owners.set(e164, PARENT);
        return new Response(null, { status: 204 });
      }
    }
    if (
      method === "POST" &&
      /^\/Account\/MA_PARENT01\/numbers\/.+\/application$/.test(path)
    )
      return failed("attach") || json({ message: "attached" });
    return json({ error: "no such route" }, 404);
  });
  return { ...state, state, fetch };
}

const callsTo = (what: RegExp, method = "POST") =>
  vobiz.state.calls.filter((c) => c.method === method && what.test(c.path));

/**
 * Every request the app may send Vobiz. Anything else (buying from inventory, releasing or unrenting a number: only
 * the admin does those, in Vobiz's portal) fails the test.
 */
const ALLOWED = [
  ["POST", new RegExp(`^/accounts/${PARENT}/sub-accounts/$`)],
  ["POST", new RegExp(`^/Account/${PARENT}/Application/$`)],
  ["POST", /^\/sub-accounts\/SA_\w+\/kyc-sessions$/],
  ["GET", /^\/sub-accounts\/SA_\w+\/kyc\/status$/],
  ["GET", new RegExp(`^/Account/${PARENT}/numbers$`)],
  [
    "POST",
    new RegExp(`^/account/${PARENT}/numbers/\\+\\d+/assign-subaccount$`),
  ],
  [
    "DELETE",
    new RegExp(`^/account/${PARENT}/numbers/\\+\\d+/assign-subaccount$`),
  ],
  ["POST", new RegExp(`^/Account/${PARENT}/numbers/\\+\\d+/application$`)],
  ["POST", /^\/api\/v1\/Account\/SA_\w+\/Call\/$/], // the sub-account placing a call, with its own token
] as const;
const onlyAllowedRequests = (requests = vobiz.state.calls) =>
  expect(
    requests.filter(
      (c) =>
        !ALLOWED.some(
          ([method, path]) => c.method === method && path.test(c.path),
        ),
    ),
  ).toEqual([]);

test("the allowlist refuses buying, releasing and anything else", () => {
  const refused = [
    {
      method: "POST",
      path: `/Account/${PARENT}/numbers/purchase-from-inventory`,
    },
    { method: "GET", path: `/Account/${PARENT}/inventory/numbers` },
    { method: "DELETE", path: `/Account/${PARENT}/numbers/+918050000001` },
    {
      method: "GET",
      path: `/account/${PARENT}/numbers/+918050000001/assign-subaccount`,
    },
  ];
  expect(() => onlyAllowedRequests(refused)).toThrow();
  expect(() =>
    onlyAllowedRequests([
      {
        method: "DELETE",
        path: `/account/${PARENT}/numbers/+918050000001/assign-subaccount`,
      },
    ]),
  ).not.toThrow();
});

beforeEach(() => {
  vi.stubEnv("PUBLIC_BASE_URL", BASE);
  vi.stubEnv("RUNTIME_PUBLIC_URL", "https://voice.example.com");
  vi.stubEnv("RUNTIME_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv("CREDENTIALS_KEY", randomBytes(32).toString("base64"));
  vi.stubEnv("VOBIZ_PARENT_AUTH_ID", PARENT);
  vi.stubEnv("VOBIZ_PARENT_AUTH_TOKEN", PARENT_TOKEN);
  vi.stubEnv("NUMBER_MONTHLY_PRICE_PAISE", String(PRICE));
  vi.stubEnv("CALL_PRICE_PAISE_PER_MINUTE", "150");
  vi.stubEnv("CALL_MIN_BALANCE_MINUTES", "");
  vobiz = fakeVobiz();
  vi.stubGlobal("fetch", vobiz.fetch);
  logs = [];
  for (const level of ["log", "info", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation((...args) => {
      logs.push(args.map(String).join(" "));
    });
});
afterEach(() => {
  const requests = vobiz.state.calls;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  onlyAllowedRequests(requests);
});

async function newScope(role = "owner"): Promise<OrgScope> {
  const [user] = await db
    .insert(users)
    .values({ name: "Asha", email: `${randomUUID()}@example.com` })
    .returning({ id: users.id });
  const scope = { userId: user!.id, ...(await startingOrganization(user!.id)) };
  return { ...scope, role };
}

let numberSeq = 0;
/** A number the admin bought on the parent account: in stock until a workspace rents it. */
const forSale = () => {
  const e164 = `+9180${String(50_000_000 + ++numberSeq)}`;
  vobiz.state.owners.set(e164, PARENT);
  return e164;
};

/** Rents as the page does: the monthly price it showed caps the price (here, the price unless said). */
const buy = (scope: OrgScope, e164: string, shownPaise = PRICE) =>
  buyNumber(scope, e164, shownPaise);

const topUp = (scope: OrgScope, paise: number) =>
  addCredits({
    organizationId: scope.organizationId,
    paise,
    kind: "topup",
    key: `topup:${randomUUID()}`,
  });

const VERIFIED = { overall_status: "verified", kyc_calls_blocked: false };
const FAILED = { overall_status: "failed", kyc_calls_blocked: true };

/** A workspace whose sub-account Vobiz has verified. */
async function verified(credits = 100_000) {
  const scope = await newScope();
  const started = await startNumberSetup(scope);
  expect(started.redirect).toMatch(/^https:\/\/kyc\.vobiz\.ai\/verify/);
  vobiz.state.kyc = VERIFIED;
  expect(await confirmKyc(scope.organizationId)).toBe("completed");
  if (credits) await topUp(scope, credits);
  return scope;
}

const line = async (scope: OrgScope) => {
  const [row] = await withOrg(scope.organizationId, (tx) =>
    tx.select().from(telephonyAccounts),
  );
  return row!;
};
const numberRows = (scope: OrgScope) =>
  withOrg(scope.organizationId, (tx) => tx.select().from(phoneNumbers));

const hmacHex = (key: string, body: string) =>
  createHmac("sha256", key).update(body).digest("hex");
const webhook = (
  url: string,
  body: string,
  signature = `sha256=${hmacHex(PARENT_TOKEN, body)}`,
) =>
  kycRoute(
    new Request(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-vobiz-signature": signature,
      },
      body,
    }),
  );

describe("price and settings", () => {
  test("one flat monthly price in paise, and the parent account must be set", () => {
    expect(numberMonthlyPaise()).toBe(PRICE);
    for (const bad of ["0", "-5", "12.5", "abc"]) {
      vi.stubEnv("NUMBER_MONTHLY_PRICE_PAISE", bad);
      expect(numberMonthlyPaise()).toBeUndefined();
      expect(numbersProblem()).toContain("NUMBER_MONTHLY_PRICE_PAISE");
    }
    vi.stubEnv("NUMBER_MONTHLY_PRICE_PAISE", String(PRICE));
    vi.stubEnv("VOBIZ_PARENT_AUTH_TOKEN", "");
    expect(numbersProblem()).toContain(
      "VOBIZ_PARENT_AUTH_ID and VOBIZ_PARENT_AUTH_TOKEN",
    );
    vi.stubEnv("VOBIZ_PARENT_AUTH_TOKEN", PARENT_TOKEN);
    expect(numbersProblem()).toBeUndefined();
  });

  test("without the parent account nothing is asked of Vobiz", async () => {
    vi.stubEnv("VOBIZ_PARENT_AUTH_ID", "");
    const scope = await newScope();
    expect((await startNumberSetup(scope)).error).toContain("isn't set up yet");
    expect(vobiz.fetch).not.toHaveBeenCalled();
  });
});

describe("getting a number: the sub-account and KYC", () => {
  test("creates a sealed sub-account and its Application, then sends the browser to Vobiz's KYC page", async () => {
    const scope = await newScope();
    const started = await startNumberSetup(scope);
    expect(started).toEqual({
      redirect: expect.stringMatching(/^https:\/\/kyc\.vobiz\.ai\//),
    });

    const account = await line(scope);
    expect(account).toMatchObject({
      managed: true,
      kycStatus: "pending",
      authId: "SA_TEST1",
    });
    const [sealed] = await withOrg(scope.organizationId, (tx) =>
      tx.select().from(telephonyCredentials),
    );
    expect(sealed!.secret).not.toContain(SUB_TOKEN);
    expect(openSecret(sealed!.secret, account.id)).toBe(SUB_TOKEN);

    const [app] = callsTo(/\/Application\/$/);
    expect(app!.body).toMatchObject({
      answer_url: ANSWER,
      hangup_url: `${BASE}/api/telephony/vobiz/hangup`,
      sub_account: "SA_TEST1",
      answer_method: "POST",
    });
    expect(account.vobizAppId).toBe("app-2");
    const [session] = callsTo(/kyc-sessions$/);
    expect(session!.body).toMatchObject({
      account_auth_id: "SA_TEST1",
      flow_type: "redirect",
      redirect_url: `${BASE}/settings/phone-line/kyc-return`,
    });
    expect(String(session!.body!.webhook_url)).toMatch(
      new RegExp(
        `^${BASE}/api/telephony/vobiz/kyc\\?o=${scope.organizationId}&call=${account.id}&sig=`,
      ),
    );

    // Neither the page's data nor the logs ever hold a token.
    const shown = JSON.stringify(await getPhoneLine(scope));
    expect(shown).not.toContain(SUB_TOKEN);
    expect(logs.join("\n")).not.toMatch(/token-0123/);
  });

  test("continuing starts a new session on the same sub-account; nothing is made twice", async () => {
    const scope = await newScope();
    await startNumberSetup(scope);
    await startNumberSetup(scope);
    expect(callsTo(/sub-accounts\/$/)).toHaveLength(1);
    expect(callsTo(/\/Application\/$/)).toHaveLength(1);
    expect(callsTo(/kyc-sessions$/)).toHaveLength(2);
    expect((await line(scope)).kycSessionId).toBe("kyc-4");
  });

  test("members can't start KYC; a workspace with its own Vobiz account can't either", async () => {
    const member = await newScope("member");
    expect((await startNumberSetup(member)).error).toContain(
      "owners and admins",
    );
    const own = await newScope();
    expect(
      await connectVobiz(own, {
        authId: "MA_OWN01",
        authToken: "own-token-123456",
      }),
    ).toEqual({});
    expect((await startNumberSetup(own)).error).toContain(
      "its own Vobiz account",
    );
    expect(vobiz.fetch).not.toHaveBeenCalled();
  });

  test("a signed webhook is confirmed with Vobiz before the status changes; PAN and Aadhaar are never kept", async () => {
    const scope = await newScope();
    await startNumberSetup(scope);
    const webhookUrl = String(callsTo(/kyc-sessions$/)[0]!.body!.webhook_url);
    const account = await line(scope);
    vobiz.state.kyc = VERIFIED;
    const body = JSON.stringify({
      event: "kyc.completed",
      session_id: account.kycSessionId,
      account_auth_id: PARENT, // Vobiz may name the parent here: never trusted either way
      session_status: "kyc_completed",
    });
    const response = await webhook(webhookUrl, body);
    expect(response.status).toBe(200);
    // The status of the workspace's own sub-account, from our database.
    expect(callsTo(/kyc\/status$/, "GET").map((c) => c.path)).toEqual([
      `/sub-accounts/${account.authId}/kyc/status`,
    ]);
    const after = await line(scope);
    expect(after.kycStatus).toBe("completed");
    expect(JSON.stringify(after)).not.toContain("ABCDE1234F");
    const audits = await withOrg(scope.organizationId, (tx) =>
      tx.select().from(auditLogs),
    );
    expect(JSON.stringify(audits)).not.toContain("ABCDE1234F");
    expect(audits.map((a) => a.action)).toContain("telephony.kyc_completed");
    expect(logs.join("\n")).not.toContain("ABCDE1234F");

    // A repeat changes nothing, and verified stays verified.
    vobiz.state.kyc = FAILED;
    expect((await webhook(webhookUrl, body)).status).toBe(200);
    expect((await line(scope)).kycStatus).toBe("completed");
  });

  test("a forged webhook is refused and changes nothing", async () => {
    const scope = await newScope();
    await startNumberSetup(scope);
    const webhookUrl = String(callsTo(/kyc-sessions$/)[0]!.body!.webhook_url);
    const account = await line(scope);
    vobiz.state.kyc = VERIFIED;
    const body = JSON.stringify({
      event: "kyc.completed",
      session_id: account.kycSessionId,
    });

    expect(
      (await webhook(webhookUrl, body, `sha256=${hmacHex("guess", body)}`))
        .status,
    ).toBe(403);
    expect((await webhook(webhookUrl, body, "")).status).toBe(403);
    expect(
      (await webhook(webhookUrl, body, hmacHex(PARENT_TOKEN, body))).status,
    ).toBe(403); // no "sha256="
    // Signed by Vobiz, but not to the address we signed for this workspace.
    const unsigned = webhookUrl.replace(/sig=[^&]+/, "sig=forged");
    expect((await webhook(unsigned, body)).status).toBe(403);
    const other = await newScope();
    const elsewhere = webhookUrl.replace(
      scope.organizationId,
      other.organizationId,
    );
    expect((await webhook(elsewhere, body)).status).toBe(403);

    expect(callsTo(/kyc\/status$/, "GET")).toHaveLength(0);
    expect((await line(scope)).kycStatus).toBe("pending");
  });

  test("an earlier session of the workspace's sub-account completes it: by webhook or by coming back", async () => {
    // By webhook: the first session finished after newer ones were started.
    const scope = await newScope();
    await startNumberSetup(scope);
    const webhookUrl = String(callsTo(/kyc-sessions$/)[0]!.body!.webhook_url);
    const first = (await line(scope)).kycSessionId!;
    await startNumberSetup(scope);
    expect((await line(scope)).kycSessionId).not.toBe(first);
    vobiz.state.kyc = VERIFIED;
    await webhook(
      webhookUrl,
      JSON.stringify({ event: "kyc.completed", session_id: first }),
    );
    expect((await line(scope)).kycStatus).toBe("completed");

    // Coming back from Vobiz's page (its query is ignored): the same read.
    const back = await newScope();
    await startNumberSetup(back);
    await startNumberSetup(back);
    expect(await confirmKyc(back.organizationId)).toBe("completed");
    expect((await line(back)).kycStatus).toBe("completed");
  });

  test("Vobiz's status decides: unblocked calls verify, a failure fails, anything else stays pending", async () => {
    const scope = await newScope();
    await startNumberSetup(scope);
    for (const kyc of [
      { overall_status: "pending", kyc_calls_blocked: true },
      { overall_status: "not_started", kyc_calls_blocked: true },
      { overall_status: "verified", kyc_calls_blocked: true }, // a document still missing
    ]) {
      vobiz.state.kyc = kyc;
      expect(await confirmKyc(scope.organizationId)).toBe("pending");
    }
    vobiz.state.kyc = FAILED;
    expect(await confirmKyc(scope.organizationId)).toBe("failed");
    expect((await line(scope)).kycStatus).toBe("failed");
  });

  test("an unreadable status changes nothing and logs only its HTTP status", async () => {
    const scope = await newScope();
    await startNumberSetup(scope);
    for (const http of [404, 500]) {
      vobiz.state.kycHttp = http;
      logs = [];
      expect(await confirmKyc(scope.organizationId)).toBe("pending");
      expect(logs).toEqual([`Vobiz KYC status read failed (HTTP ${http}).`]);
    }
    vobiz.state.kycHttp = 200;
    vobiz.state.kyc = { overall_status: "verified", kyc_calls_blocked: "no" };
    logs = [];
    expect(await confirmKyc(scope.organizationId)).toBe("pending");
    expect(logs).toEqual([
      'Vobiz KYC status read failed (HTTP 200). Reply shape: {sub_account_id: string, kyc_mode: "customer_use", ' +
        'business_type: "individual", verifications: {pan: {status: "verified", value: string}}, ' +
        'overall_status: "verified", kyc_calls_blocked: string}',
    ]);
    expect((await line(scope)).kycStatus).toBe("pending");
  });

  test("Vobiz's live reply shape (auth_id, kyc_status) is read too", async () => {
    const scope = await newScope();
    await startNumberSetup(scope);
    const { authId } = await line(scope);
    const live = (kyc_status: string) => ({
      sub_account_id: undefined, // the live reply has none of the documented fields
      kyc_mode: undefined,
      verifications: undefined,
      api_id: "req-1",
      account_id: 42,
      auth_id: authId,
      kyc_status,
      business_type: "individual",
      pan_status: kyc_status,
      pan_verified_name: "Some Person",
      pan_masked: "XXXXX1234X",
      name_match: true,
    });
    vobiz.state.kyc = live("pending");
    expect(await confirmKyc(scope.organizationId)).toBe("pending");
    vobiz.state.kyc = live("verified");
    expect(await confirmKyc(scope.organizationId)).toBe("completed");
    expect((await line(scope)).kycStatus).toBe("completed");
    expect(logs.join("\n")).not.toMatch(/Some Person|XXXXX1234X/);

    const other = await newScope();
    await startNumberSetup(other);
    vobiz.state.kyc = { ...live("verified"), auth_id: "SA_SOMEONE_ELSE" };
    expect(await confirmKyc(other.organizationId)).toBe("pending");
    vobiz.state.kyc = live("failed");
    vobiz.state.kyc.auth_id = (await line(other)).authId;
    expect(await confirmKyc(other.organizationId)).toBe("failed");
  });

  test("a status for another sub-account changes nothing", async () => {
    const scope = await newScope();
    await startNumberSetup(scope);
    vobiz.state.kyc = { ...VERIFIED, sub_account_id: "SA_SOMEONE_ELSE" };
    expect(await confirmKyc(scope.organizationId)).toBe("pending");
    expect((await line(scope)).kycStatus).toBe("pending");
  });

  test("Phone numbers re-checks a pending workspace once per visit, rate-limited, and nothing else", async () => {
    const scope = await newScope();
    await refreshKyc(scope); // no line yet
    await startNumberSetup(scope);
    vobiz.state.kyc = VERIFIED;
    await refreshKyc(scope);
    expect((await line(scope)).kycStatus).toBe("completed");
    await refreshKyc(scope); // verified: nothing to ask
    expect(callsTo(/kyc\/status$/, "GET")).toHaveLength(1);

    // Past the per-person limit, the page still renders without asking Vobiz.
    const stuck = await newScope();
    await startNumberSetup(stuck);
    vobiz.state.kyc = { overall_status: "pending", kyc_calls_blocked: true };
    for (let i = 0; i < 61; i++) await refreshKyc(stuck);
    expect(callsTo(/kyc\/status$/, "GET")).toHaveLength(61); // 1 + the 60 allowed
  });

  test("a failed or expired verification can be started again", async () => {
    const scope = await newScope();
    await startNumberSetup(scope);
    vobiz.state.kyc = FAILED;
    expect(await confirmKyc(scope.organizationId)).toBe("failed");
    expect(await startNumberSetup(scope)).toHaveProperty("redirect");
    expect((await line(scope)).kycStatus).toBe("pending");
  });

  test("the sub-account's line can't be disconnected, overwritten, or given numbers by hand", async () => {
    const scope = await verified();
    expect(
      (
        await connectVobiz(scope, {
          authId: "MA_OTHER",
          authToken: "x-token-123456",
        })
      ).error,
    ).toContain("comes from us");
    expect((await addPhoneNumber(scope, "+918000000001")).error).toContain(
      "comes from us",
    );
    expect(await buy(scope, forSale())).toEqual({});
    expect((await disconnectVobiz(scope)).error).toContain("comes from us");
    expect(await line(scope)).toMatchObject({
      managed: true,
      kycStatus: "completed",
    });
  });

  test("a line from us with no numbers can be disconnected (owners and admins), to bring your own", async () => {
    const scope = await newScope();
    await startNumberSetup(scope); // KYC never finished
    expect(
      (await disconnectVobiz({ ...scope, role: "member" })).error,
    ).toContain("owners and admins");
    expect(await disconnectVobiz(scope)).toEqual({});
    expect((await getPhoneLine(scope)).account).toBeNull();
    expect(
      await withOrg(scope.organizationId, (tx) =>
        tx.select().from(telephonyCredentials),
      ),
    ).toHaveLength(0);
    expect(
      await connectVobiz(scope, {
        authId: "MA_OWN02",
        authToken: "own-token-123456",
      }),
    ).toEqual({});
    expect(callsTo(/./, "DELETE")).toHaveLength(0); // the sub-account stays on our parent account
  });
});

describe("renting a number from stock", () => {
  test("only after KYC, and members can't search, rent, retry or give back", async () => {
    const pending = await newScope();
    await startNumberSetup(pending);
    await topUp(pending, 100_000);
    const e164 = forSale();
    expect((await buy(pending, e164)).error).toContain("Verify");
    expect(await findNumbers(pending, "80")).toHaveProperty("error");

    const scope = await verified();
    const member = { ...scope, role: "member" };
    expect((await buy(member, e164)).error).toContain("owners and admins");
    expect(await findNumbers(member, "80")).toHaveProperty("error");
    expect((await retryNumberSetup(member, randomUUID())).error).toContain(
      "owners and admins",
    );
    expect((await releaseManagedNumber(member, randomUUID())).error).toContain(
      "owners and admins",
    );
    expect(callsTo(/assign-subaccount$/)).toHaveLength(0);
  });

  const numbersOf = (found: Awaited<ReturnType<typeof findNumbers>>) =>
    "numbers" in found ? found.numbers.map((n) => n.e164) : found;
  const listUrls = () =>
    vobiz.fetch.mock.calls
      .map(([url]) => url)
      .filter((url) => url.includes(`/Account/${PARENT}/numbers?`));

  test("stock is the parent's own numbers: not those assigned to a sub-account, nor any a workspace here holds", async () => {
    const scope = await verified();
    const other = await verified();
    const free = forSale();
    const rented = forSale();
    const elsewhere = forSale();
    const blocked = forSale();
    expect(await buy(other, rented)).toEqual({});
    vobiz.state.owners.set(elsewhere, "SA_SOMEBODY"); // e.g. assigned by hand in Vobiz's portal
    vobiz.state.status.set(blocked, "pending_release");
    // Held by a workspace here, though Vobiz still shows it on the parent (e.g. a rental being set up).
    const reserved = forSale();
    const otherLine = await line(other);
    await withOrg(other.organizationId, (tx) =>
      tx.insert(phoneNumbers).values({
        organizationId: other.organizationId,
        accountId: otherLine.id,
        number: reserved,
        managed: true,
        status: "pending",
        monthlyPaise: PRICE,
      }),
    );
    expect(await findNumbers(scope, "")).toEqual({
      numbers: [{ e164: free }],
      more: false,
    });
    expect(await findNumbers(scope, free.slice(5, 11))).toEqual({
      numbers: [{ e164: free }],
      more: false,
    });
  });

  test("with no search it browses the whole stock, a page at a time; Show more keeps going", async () => {
    const scope = await verified();
    const all = Array.from({ length: 105 }, () => forSale());
    const first = await findNumbers(scope, "");
    expect(numbersOf(first)).toEqual(all.slice(0, 100));
    expect(first).toMatchObject({ more: true });
    const second = await findNumbers(scope, "", 2);
    expect(numbersOf(second)).toEqual(all.slice(100));
    expect(second).toMatchObject({ more: false });
    // A bad page number is the first page.
    expect(numbersOf(await findNumbers(scope, "", "x"))).toEqual(
      all.slice(0, 100),
    );
    expect(numbersOf(await findNumbers(scope, "", 0))).toEqual(
      all.slice(0, 100),
    );
    expect(listUrls().map((url) => new URL(url).search)).toEqual([
      "?search=&page=1&per_page=100",
      "?search=&page=2&per_page=100",
      "?search=&page=1&per_page=100",
      "?search=&page=1&per_page=100",
    ]);
  });

  test("a page with nothing free still offers the next; without a total, a short page ends", async () => {
    const scope = await verified();
    const taken = Array.from({ length: 100 }, () => forSale());
    for (const e164 of taken) vobiz.state.owners.set(e164, "SA_SOMEBODY");
    const free = forSale();
    expect(await findNumbers(scope, "")).toEqual({ numbers: [], more: true });
    expect(numbersOf(await findNumbers(scope, "", 2))).toEqual([free]);
    vobiz.state.noTotal = true;
    expect(await findNumbers(scope, "")).toMatchObject({ more: true });
    expect(await findNumbers(scope, "", 2)).toMatchObject({ more: false });
  });

  test("a list Vobiz sends in a shape we can't read offers nothing and logs only its shape", async () => {
    const scope = await verified();
    const e164 = forSale();
    vobiz.state.fail.add("odd_list");
    expect(await findNumbers(scope, "")).toEqual({
      error: expect.stringContaining("Vobiz couldn't be reached"),
    });
    expect(logs).toContain(
      "Vobiz numbers list not fully readable (HTTP 200). Reply shape: {numbers: [0 × ?]}",
    );
    vobiz.state.fail.clear();
    vobiz.state.ownerField = "owner_auth"; // no owner we know how to read: never offered
    logs = [];
    expect(await findNumbers(scope, "")).toEqual({ numbers: [], more: false });
    expect(logs.join("\n")).toContain("owner_auth: string");
    expect(logs.join("\n")).not.toContain(e164.slice(1));
    expect(logs.join("\n")).not.toContain(PARENT);
    vobiz.state.ownerField = "auth_id"; // the number object's own name for it
    expect(numbersOf(await findNumbers(scope, ""))).toEqual([e164]);
  });

  test("as live: an empty account_id is the parent's own, unassigned number (offered, rented, given back)", async () => {
    vobiz.state.blankParent = true;
    const scope = await verified(20_000);
    const e164 = forSale();
    const elsewhere = forSale();
    vobiz.state.owners.set(elsewhere, "SA_SOMEBODY"); // linked to a sub-account: named, so not stock
    const trial = forSale();
    vobiz.state.trial.add(trial); // Vobiz's lent trial number: assigning it is refused, so never offered
    logs = [];
    expect(numbersOf(await findNumbers(scope, ""))).toEqual([e164]);
    expect(logs.join("\n")).not.toContain("not fully readable");
    expect(await buy(scope, e164)).toEqual({});
    expect(vobiz.state.owners.get(e164)).toBe((await line(scope)).authId);
  });

  test("charges the flat price once for the first month, assigns it to the sub-account and wires it", async () => {
    const scope = await verified(20_000);
    const e164 = forSale();
    expect(await buy(scope, e164)).toEqual({});
    expect(await creditBalance(scope)).toBe(20_000 - PRICE);

    const [row] = await numberRows(scope);
    expect(row).toMatchObject({
      number: e164,
      managed: true,
      status: "active",
      monthlyPaise: PRICE,
      assignedAt: expect.any(Date),
    });
    const month = row!.paidThrough!.getTime() - Date.now();
    expect(month).toBeGreaterThan(27 * 86_400_000);
    expect(month).toBeLessThan(32 * 86_400_000);

    const account = await line(scope);
    expect(vobiz.state.owners.get(e164)).toBe(account.authId);
    expect(callsTo(/assign-subaccount$/)).toEqual([
      {
        method: "POST",
        path: `/account/${PARENT}/numbers/${e164}/assign-subaccount`,
        body: { sub_account_id: account.authId },
      },
    ]);
    expect(callsTo(/\/application$/)[0]).toMatchObject({
      path: `/Account/${PARENT}/numbers/${e164}/application`,
      body: { application_id: account.vobizAppId },
    });
    const entries = await withOrg(scope.organizationId, (tx) =>
      tx.select().from(creditEntries),
    );
    expect(entries.filter((e) => e.kind === "number_purchase")).toEqual([
      expect.objectContaining({
        paise: -PRICE,
        key: `number_purchase:${row!.id}`,
      }),
    ]);
  });

  test("not enough credits: nothing assigned, nothing charged, the number stays in stock", async () => {
    const scope = await verified(PRICE - 1);
    const e164 = forSale();
    expect((await buy(scope, e164)).error).toContain("Not enough credits");
    expect(await creditBalance(scope)).toBe(PRICE - 1);
    expect(await numberRows(scope)).toHaveLength(0);
    expect(callsTo(/assign-subaccount$/)).toHaveLength(0);
    expect(numbersOf(await findNumbers(scope, ""))).toContain(e164);
  });

  test("a number not in stock now, or not a number, isn't rented: the page's list isn't trusted", async () => {
    const scope = await verified();
    expect((await buy(scope, "+918099999999")).error).toBe(
      "That number was just taken. Pick another.",
    );
    const elsewhere = forSale();
    vobiz.state.owners.set(elsewhere, "SA_SOMEBODY");
    expect((await buy(scope, elsewhere)).error).toContain("just taken");
    expect((await buy(scope, "abc")).error).toBeDefined();
    expect(await creditBalance(scope)).toBe(100_000);
    expect(callsTo(/assign-subaccount$/)).toHaveLength(0);
  });

  test("a second click, or another workspace, can't rent it again or charge twice", async () => {
    const scope = await verified();
    const other = await verified();
    const e164 = forSale();
    expect(await buy(scope, e164)).toEqual({});
    expect((await buy(scope, e164)).error).toContain("just taken");
    expect(await creditBalance(scope)).toBe(100_000 - PRICE);
    expect((await buy(other, e164)).error).toContain("just taken");
    expect(await creditBalance(other)).toBe(100_000);
    expect(callsTo(/assign-subaccount$/)).toHaveLength(1);
  });

  test("two workspaces picking the same number at once: exactly one gets it, the other isn't charged", async () => {
    const [a, b] = [await verified(), await verified()];
    const e164 = forSale();
    const results = await Promise.all([buy(a, e164), buy(b, e164)]);
    expect(results.filter((r) => !r.error)).toHaveLength(1);
    expect(results.filter((r) => r.error)).toEqual([
      { error: "That number was just taken. Pick another." },
    ]);
    const balances = [await creditBalance(a), await creditBalance(b)].sort(
      (x, y) => x - y,
    );
    expect(balances).toEqual([100_000 - PRICE, 100_000]);
    expect(callsTo(/assign-subaccount$/)).toHaveLength(1);
  });

  test("Vobiz refusing the assignment refunds the credits and leaves the number in stock", async () => {
    const scope = await verified();
    const e164 = forSale();
    vobiz.state.fail.add("assign_refused");
    logs = [];
    expect((await buy(scope, e164)).error).toContain("refunded");
    expect(logs).toContain(
      `Vobiz refused to assign to a sub-account …${e164.slice(-4)} (HTTP 404): error: not_found; message: number or sub-account not found`,
    );
    expect(logs.join("\n")).not.toContain(e164.slice(1));
    expect(await creditBalance(scope)).toBe(100_000);
    expect(await numberRows(scope)).toHaveLength(0);
    const kinds = await withOrg(scope.organizationId, (tx) =>
      tx.select({ kind: creditEntries.kind }).from(creditEntries),
    );
    expect(kinds.map((k) => k.kind).sort()).toEqual([
      "number_purchase",
      "refund",
      "topup",
    ]);
    vobiz.state.fail.clear();
    expect(numbersOf(await findNumbers(scope, ""))).toContain(e164);
    expect(await buy(scope, e164)).toEqual({}); // and it can be rented later
  });

  test("a failed assignment isn't refunded at once even if the list shows it on the parent: the daily job refunds it", async () => {
    const scope = await verified();
    const e164 = forSale();
    vobiz.state.fail.add("assign"); // a 500: the parent's list then shows it still on the parent, but may lag
    expect((await buy(scope, e164)).error).toContain(
      "Within a few days it's either set up here or your credits are refunded.",
    );
    expect((await numberRows(scope))[0]!.status).toBe("pending");
    expect(await creditBalance(scope)).toBe(100_000 - PRICE);
    vobiz.state.fail.clear();
    await renewDueNumbers(new Date(Date.now() + 31 * 60 * 1000));
    expect(await creditBalance(scope)).toBe(100_000);
    expect(await numberRows(scope)).toHaveLength(0);
    expect(logs).toContainEqual(
      expect.stringContaining(
        `Refunded the rental of …${e164.slice(-4)} (workspace ${scope.organizationId})`,
      ),
    );
    expect(logs.join("\n")).not.toContain(e164.slice(1));
    expect(await buy(scope, e164)).toEqual({}); // back in stock
  });

  test("assigned but not wired: kept, not refunded, and Retry setup finishes without charging again", async () => {
    const scope = await verified();
    const e164 = forSale();
    vobiz.state.fail.add("attach");
    expect((await buy(scope, e164)).error).toContain("Retry setup");
    const [row] = await numberRows(scope);
    expect(row!.status).toBe("setup_failed");
    expect(await creditBalance(scope)).toBe(100_000 - PRICE);

    expect((await retryNumberSetup(scope, row!.id)).error).toContain(
      "Retry setup",
    );
    vobiz.state.fail.clear();
    expect(await retryNumberSetup(scope, row!.id)).toEqual({});
    expect((await numberRows(scope))[0]!.status).toBe("active");
    expect(callsTo(/assign-subaccount$/)).toHaveLength(1); // assigned once: a repeat would be refused
    expect(await creditBalance(scope)).toBe(100_000 - PRICE);
    expect((await retryNumberSetup(scope, row!.id)).error).toContain(
      "doesn't need",
    );
  });

  test("the price shown is a ceiling: a higher price now is refused, never charged", async () => {
    const scope = await verified();
    const e164 = forSale();
    expect((await buy(scope, e164, PRICE - 1)).error).toBe(
      "The price changed to ₹120 a month. Check it and pick again.",
    );
    expect((await buy(scope, e164, Number.NaN)).error).toBeDefined();
    expect(await creditBalance(scope)).toBe(100_000);
    expect(await numberRows(scope)).toHaveLength(0);
    expect(await buy(scope, e164, PRICE + 5_000)).toEqual({});
    expect(await creditBalance(scope)).toBe(100_000 - PRICE);
  });
});

/** A bought number with an online agent on it, as telephony.test.ts sets one up. */
async function answeringNumber() {
  const scope = await verified();
  const e164 = forSale();
  expect(await buy(scope, e164)).toEqual({});
  const agentId = await createAgent(scope);
  await withOrg(scope.organizationId, async (tx) => {
    const [agent] = await tx
      .select()
      .from(agents)
      .where(eq(agents.id, agentId));
    await tx
      .update(agentVersions)
      .set({ approvedBy: scope.userId })
      .where(eq(agentVersions.id, agent!.draftVersionId!));
    await tx
      .update(agents)
      .set({ status: "ONLINE", deployedVersionId: agent!.draftVersionId })
      .where(eq(agents.id, agentId));
  });
  const [row] = await numberRows(scope);
  expect(await assignPhoneNumber(scope, agentId, row!.id)).toEqual({});
  return { scope, e164, id: row!.id, agentId };
}

const nonce = () => String(randomBytes(8).readBigUInt64BE()).padStart(20, "0");
const ring = (to: string, uuid = randomUUID()) =>
  answer(
    new Request("http://internal:3000/api/telephony/vobiz/answer", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        ...signCallback(ANSWER, SUB_TOKEN, nonce()), // Vobiz signs a sub-account's callbacks with its token
      },
      body: new URLSearchParams({
        CallUUID: uuid,
        From: "+919848012345",
        To: to,
        Direction: "inbound",
      }).toString(),
    }),
  );

const setPaidThrough = (scope: OrgScope, id: string, at: Date) =>
  withOrg(scope.organizationId, (tx) =>
    tx
      .update(phoneNumbers)
      .set({ paidThrough: at })
      .where(eq(phoneNumbers.id, id)),
  );

describe("answering and renewing", () => {
  test("a paid number answers with the sub-account's signature; an expired one hangs up even if the job never ran", async () => {
    const { scope, e164, id } = await answeringNumber();
    expect(await (await ring(e164)).text()).toContain("<Stream");
    await setPaidThrough(scope, id, new Date(Date.now() - 1000));
    const body = await (await ring(e164)).text();
    expect(body).toContain("<Hangup/>");
    expect(body).not.toContain("<Stream");
  });

  test("renewal charges a month once per period and moves the date on a month", async () => {
    const { scope, id } = await answeringNumber();
    const due = new Date("2026-11-01T00:00:00Z");
    await setPaidThrough(scope, id, due);
    const before = await creditBalance(scope);

    const now = new Date("2026-11-02T00:00:00Z");
    await renewDueNumbers(now);
    expect(await creditBalance(scope)).toBe(before - PRICE);
    expect((await numberRows(scope))[0]!.paidThrough!.toISOString()).toBe(
      "2026-12-01T00:00:00.000Z",
    );

    await renewDueNumbers(now);
    expect(await creditBalance(scope)).toBe(before - PRICE);
  });

  test("months the job missed are each charged once, then it's paid ahead", async () => {
    const { scope, id } = await answeringNumber();
    await setPaidThrough(scope, id, new Date("2026-08-15T00:00:00Z"));
    const before = await creditBalance(scope);
    await renewDueNumbers(new Date("2026-11-20T00:00:00Z"));
    expect(await creditBalance(scope)).toBe(before - 4 * PRICE);
    expect((await numberRows(scope))[0]!.paidThrough!.toISOString()).toBe(
      "2026-12-15T00:00:00.000Z",
    );
  });

  test("not enough credits on the renewal date: taken from the workspace at once, unassigned on Vobiz, back in stock", async () => {
    const { scope, e164, id } = await answeringNumber();
    // Spend all but 100 paise (a month is PRICE).
    await spendCredits({
      organizationId: scope.organizationId,
      paise: (await creditBalance(scope)) - 100,
      kind: "adjustment",
      key: "drain",
    });
    await setPaidThrough(scope, id, new Date(Date.now() - 1000));

    expect(await renewDueNumbers()).toMatchObject({ released: 1 });
    expect(await creditBalance(scope)).toBe(100);
    expect(await numberRows(scope)).toHaveLength(0);
    expect(callsTo(/assign-subaccount$/, "DELETE")).toEqual([
      {
        method: "DELETE",
        path: `/account/${PARENT}/numbers/${e164}/assign-subaccount`,
        body: undefined,
      },
    ]);
    expect(vobiz.state.owners.get(e164)).toBe(PARENT);
    const audits = await withOrg(scope.organizationId, (tx) =>
      tx.select().from(auditLogs),
    );
    expect(
      audits.find((a) => a.action === "telephony.number_released"),
    ).toMatchObject({
      actorId: null,
      data: { number: e164, reason: "insufficient_credits" },
    });
    expect((await ring(e164)).status).toBe(403); // not ours any more
    const next = await verified();
    expect(await findNumbers(next, "")).toMatchObject({
      numbers: expect.arrayContaining([{ e164 }]),
    });
  });

  test("Vobiz's 15-day cool-off: the number stops working at once, stays out of stock, and the daily job retries until it's back", async () => {
    const { scope, e164, id } = await answeringNumber();
    vobiz.state.fail.add("cool_off");
    expect(await releaseManagedNumber(scope, id)).toEqual({});
    const [row] = await numberRows(scope);
    expect(row).toMatchObject({ status: "releasing", agentId: null });
    expect(await (await ring(e164)).text()).toContain("<Hangup/>");
    // Never offered to (or rentable by) another workspace meanwhile.
    const other = await verified();
    vobiz.state.owners.set(e164, PARENT); // even if Vobiz's list showed it free
    expect(await findNumbers(other, "")).toEqual({ numbers: [], more: false });
    expect((await buy(other, e164)).error).toContain("just taken");
    vobiz.state.owners.set(e164, (await line(scope)).authId);

    expect(await renewDueNumbers()).toMatchObject({ release_pending: 1 });
    expect((await numberRows(scope))[0]!.status).toBe("releasing");
    const stuck = `Phone number …${e164.slice(-4)} (workspace ${scope.organizationId}) was given back over 30 days ago`;
    expect(logs.join("\n")).not.toContain(stuck);
    // Calls keep restarting the cool-off: after 30 days the admin is told, the number masked.
    await renewDueNumbers(new Date(Date.now() + 31 * 86_400_000));
    expect(logs).toContainEqual(expect.stringContaining(stuck));
    expect(logs.join("\n")).not.toContain(e164.slice(1));
    vobiz.state.fail.clear();
    await renewDueNumbers(); // other workspaces' leftovers may be released too
    expect(await numberRows(scope)).toHaveLength(0);
    expect(
      callsTo(/assign-subaccount$/, "DELETE").filter((c) =>
        c.path.includes(e164),
      ),
    ).toHaveLength(4);
    expect(vobiz.state.owners.get(e164)).toBe(PARENT);
    expect(numbersOf(await findNumbers(other, ""))).toEqual([e164]);
    expect(await buy(other, e164)).toEqual({});
  });

  test("giving back by hand: gone at once, nothing refunded; removing it as a plain number is refused", async () => {
    const { scope, id } = await answeringNumber();
    expect((await removePhoneNumber(scope, id)).error).toBeDefined();
    const balance = await creditBalance(scope);
    expect(await releaseManagedNumber(scope, id)).toEqual({});
    expect(await numberRows(scope)).toHaveLength(0);
    expect(await creditBalance(scope)).toBe(balance);
    expect((await releaseManagedNumber(scope, id)).error).toBeDefined();
  });

  test("an unassign refused otherwise counts only once the parent's list no longer shows the sub-account holding it", async () => {
    const { scope, e164, id } = await answeringNumber();
    vobiz.state.fail.add("unassign404");
    expect(await releaseManagedNumber(scope, id)).toEqual({});
    expect((await numberRows(scope))[0]!.status).toBe("releasing"); // still the sub-account's: maybe a wrong path
    vobiz.state.owners.set(e164, PARENT); // e.g. the admin took it back in Vobiz's portal
    await renewDueNumbers();
    expect(await numberRows(scope)).toHaveLength(0);
  });

  test("a failed unassign (500) isn't taken as done when the list leaves the number out: the daily job tries again", async () => {
    const { scope, e164, id } = await answeringNumber();
    vobiz.state.fail.add("unassign");
    vobiz.state.hidden.add(e164);
    expect(await releaseManagedNumber(scope, id)).toEqual({});
    expect((await numberRows(scope))[0]!.status).toBe("releasing");
    expect((await renewDueNumbers()).release_pending).toBeGreaterThan(0);
    expect((await numberRows(scope))[0]!.status).toBe("releasing");
    expect(vobiz.state.owners.get(e164)).toBe((await line(scope)).authId); // it was never unlinked

    vobiz.state.fail.clear();
    await renewDueNumbers();
    expect(await numberRows(scope)).toHaveLength(0);
    expect(vobiz.state.owners.get(e164)).toBe(PARENT);
  });
});

const numbersOf = (found: Awaited<ReturnType<typeof findNumbers>>) =>
  "numbers" in found ? found.numbers.map((n) => n.e164) : found;

describe("rentals Vobiz didn't answer", () => {
  const later = () => new Date(Date.now() + 31 * 60 * 1000);

  test("assigned but the reply was lost: Vobiz's list says so, so it's set up at once, charged once", async () => {
    const scope = await verified();
    const e164 = forSale();
    vobiz.state.fail.add("assign_lost");
    expect(await buy(scope, e164)).toEqual({});
    expect((await numberRows(scope))[0]).toMatchObject({
      status: "active",
      assignedAt: expect.any(Date),
    });
    expect(await creditBalance(scope)).toBe(100_000 - PRICE);
  });

  test("while Vobiz can't say, it stays pending (no refund); the job then sets it up or refunds once", async () => {
    const scope = await verified();
    const kept = forSale();
    const lost = forSale();
    vobiz.state.fail.add("owner_lookup");
    vobiz.state.fail.add("assign_lost");
    expect((await buy(scope, kept)).error).toContain("confirming");
    vobiz.state.fail.delete("assign_lost");
    vobiz.state.fail.add("assign");
    expect((await buy(scope, lost)).error).toContain("confirming");
    expect((await numberRows(scope)).map((r) => r.status)).toEqual([
      "pending",
      "pending",
    ]);
    expect(await creditBalance(scope)).toBe(100_000 - 2 * PRICE);

    await renewDueNumbers(new Date()); // too fresh to settle
    await renewDueNumbers(later()); // Vobiz still can't say: it waits
    expect((await numberRows(scope)).map((r) => r.status)).toEqual([
      "pending",
      "pending",
    ]);
    vobiz.state.fail.clear();
    await renewDueNumbers(later());
    const rows = await numberRows(scope);
    expect(rows).toEqual([
      expect.objectContaining({ number: kept, status: "active" }),
    ]);
    expect(rows[0]!.paidThrough!.getTime()).toBeGreaterThan(Date.now());
    expect(await creditBalance(scope)).toBe(100_000 - PRICE);
    await renewDueNumbers(later());
    expect(await creditBalance(scope)).toBe(100_000 - PRICE); // refunded once
    expect(await buy(scope, lost)).toEqual({}); // back in stock
  });

  for (const plusless of [false, true])
    test(`a number is found in Vobiz's list whether it's written ${plusless ? "without" : "with"} the "+"`, async () => {
      vobiz.state.plusless = plusless;
      const scope = await verified();
      const e164 = forSale();
      expect(numbersOf(await findNumbers(scope, ""))).toEqual([e164]);
      vobiz.state.fail.add("assign_lost");
      expect(await buy(scope, e164)).toEqual({});
      expect((await numberRows(scope))[0]!.status).toBe("active");
    });

  test("a pending row whose charge never happened is freed without a refund", async () => {
    const scope = await verified();
    const e164 = forSale();
    const account = await line(scope);
    await withOrg(scope.organizationId, (tx) =>
      tx.insert(phoneNumbers).values({
        organizationId: scope.organizationId,
        accountId: account.id,
        number: e164,
        managed: true,
        status: "pending",
        monthlyPaise: PRICE,
        createdAt: new Date(Date.now() - 60 * 60 * 1000),
      }),
    );
    await renewDueNumbers();
    expect(await numberRows(scope)).toHaveLength(0);
    expect(await creditBalance(scope)).toBe(100_000);
  });

  test("still unconfirmed after 3 days: refunded, freed, and the admin is told to check Vobiz's portal", async () => {
    const scope = await verified();
    const e164 = forSale();
    vobiz.state.fail.add("assign");
    vobiz.state.fail.add("owner_lookup"); // Vobiz never says who holds it
    expect((await buy(scope, e164)).error).toContain("confirming");
    const days = (n: number) => new Date(Date.now() + n * 86_400_000);
    await renewDueNumbers(days(2));
    expect((await numberRows(scope))[0]!.status).toBe("pending");
    expect(await creditBalance(scope)).toBe(100_000 - PRICE);
    logs = [];
    await renewDueNumbers(days(3.01));
    expect(await numberRows(scope)).toHaveLength(0);
    expect(await creditBalance(scope)).toBe(100_000);
    const told = logs.find((l) =>
      l.includes(`…${e164.slice(-4)} (workspace ${scope.organizationId})`),
    );
    expect(told).toContain("after 3 days");
    expect(told).toContain("Vobiz portal");
    expect(logs.join("\n")).not.toContain(e164.slice(1));
  });

  test("when routing isn't set up, a number pending elsewhere may be listed, but picking it fails without a charge", async () => {
    const scope = await verified();
    const other = await verified();
    const e164 = forSale();
    const otherLine = await line(other);
    await withOrg(other.organizationId, (tx) =>
      tx.insert(phoneNumbers).values({
        organizationId: other.organizationId,
        accountId: otherLine.id,
        number: e164,
        managed: true,
        status: "pending",
        monthlyPaise: PRICE,
      }),
    );
    const asSuperuser = async (statement: string) => {
      await db.execute(sql.raw("reset role"));
      await db.execute(sql.raw(statement));
      await db.execute(sql.raw("set role app"));
    };
    try {
      // As production's migrations leave it before the one-time superuser step: it sees no rows.
      await asSuperuser("alter function route_phone_number(text) owner to app");
      expect(numbersOf(await findNumbers(scope, ""))).toEqual([e164]);
      expect(await buy(scope, e164)).toEqual({
        error: "That number was just taken. Pick another.",
      });
    } finally {
      await asSuperuser(
        "alter function route_phone_number(text) owner to postgres",
      );
      await asSuperuser(
        "grant execute on function route_phone_number(text) to app",
      );
    }
    expect(await creditBalance(scope)).toBe(100_000);
    expect(await numberRows(scope)).toHaveLength(0);
    expect(callsTo(/assign-subaccount$/)).toHaveLength(0);
    await withOrg(other.organizationId, (tx) =>
      tx.delete(phoneNumbers).where(eq(phoneNumbers.number, e164)),
    );
  });

  test("a KYC webhook body over 64 KB is refused unread, with or without content-length", async () => {
    const huge = "x".repeat(70 * 1024);
    const stream = new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode(huge));
        c.close();
      },
    });
    const request = new Request(`${BASE}/api/telephony/vobiz/kyc`, {
      method: "POST",
      body: stream,
      duplex: "half",
    } as RequestInit);
    expect((await kycRoute(request)).status).toBe(413);
  });
});

describe("call minutes on numbers from us", () => {
  const HANGUP = `${BASE}/api/telephony/vobiz/hangup`;
  const END = {
    status: "ended" as const,
    language: "en-IN",
    outcome: "ended" as const,
    collected: {},
    events: [{ type: "heard", text: "hello" }],
    latency: [],
    failure_reason: null,
  };
  const hangUp = (to: string, uuid: string) =>
    hangupRoute(
      new Request("http://internal:3000/api/telephony/vobiz/hangup", {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          ...signCallback(HANGUP, SUB_TOKEN, nonce()),
        },
        body: new URLSearchParams({
          CallUUID: uuid,
          From: "+919848012345",
          To: to,
          Direction: "inbound",
          Duration: "9999", // Vobiz's Duration (unit unverified) isn't what's charged
        }).toString(),
      }),
    );
  const minuteEntries = (scope: OrgScope) =>
    withOrg(scope.organizationId, (tx) =>
      tx
        .select()
        .from(creditEntries)
        .where(eq(creditEntries.kind, "call_minutes")),
    );
  const drainTo = async (scope: OrgScope, paise: number) =>
    spendCredits({
      organizationId: scope.organizationId,
      paise: (await creditBalance(scope)) - paise,
      kind: "adjustment",
      key: `drain:${randomUUID()}`,
    });

  /** An answered incoming call whose runtime session connected `seconds` ago (or never). */
  async function answered(seconds: number | null) {
    const line = await answeringNumber();
    const uuid = randomUUID();
    const xml = await (await ring(line.e164, uuid)).text();
    const session = readSessionToken(xml.match(/token=([^<]+)</)![1])!;
    if (seconds !== null)
      await withOrg(line.scope.organizationId, (tx) =>
        tx
          .update(calls)
          .set({ connectedAt: new Date(Date.now() - seconds * 1000) })
          .where(eq(calls.id, session.sid)),
      );
    return { ...line, uuid, session };
  }

  test("every started minute is charged; a call that never connected costs nothing", () => {
    expect(
      [0, 1, 59, 60, 61, 119.5, -5].map((s) => billedMinutes(s * 1000)),
    ).toEqual([0, 1, 1, 1, 2, 2, 0]);
  });

  test("charged once when Vobiz's hangup comes first, then the runtime's report", async () => {
    const { scope, e164, uuid, session } = await answered(61);
    const before = await creditBalance(scope);
    expect((await hangUp(e164, uuid)).status).toBe(200);
    expect(await endCall(session, END)).toBe(true);
    expect(await creditBalance(scope)).toBe(before - 2 * 150);
    const entries = await minuteEntries(scope);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      paise: -300,
      key: `call_minutes:${session.sid}`,
      description: "Call, 2 min",
    });
  });

  test("charged once when the runtime's report comes first, then Vobiz's hangup", async () => {
    const { scope, e164, uuid, session } = await answered(30);
    const before = await creditBalance(scope);
    expect(await endCall(session, END)).toBe(true);
    await hangUp(e164, uuid);
    expect(await creditBalance(scope)).toBe(before - 150);
    expect(await minuteEntries(scope)).toHaveLength(1);
  });

  test("a call the runtime never connected to costs nothing", async () => {
    const { scope, e164, uuid } = await answered(null);
    const before = await creditBalance(scope);
    await hangUp(e164, uuid);
    expect(await creditBalance(scope)).toBe(before);
    expect(await minuteEntries(scope)).toHaveLength(0);
  });

  test("what the balance can't cover is noted, never taken below zero", async () => {
    const { scope, e164, uuid } = await answered(61); // 300 paise
    await drainTo(scope, 100);
    await hangUp(e164, uuid);
    expect(await creditBalance(scope)).toBe(0);
    const [entry] = await minuteEntries(scope);
    expect(entry!.paise).toBe(-100);
    expect(entry!.description).toContain("₹2 not charged");
    expect(logs.join("\n")).not.toContain(e164);
  });

  test("below the minimum, or without a price, incoming calls are hung up", async () => {
    const { scope, e164 } = await answeringNumber();
    await drainTo(scope, 299); // the minimum is 2 minutes: 300 paise
    expect(await (await ring(e164)).text()).toContain("<Hangup/>");
    await topUp(scope, 1);
    expect(await (await ring(e164)).text()).toContain("<Stream");
    vi.stubEnv("CALL_PRICE_PAISE_PER_MINUTE", "");
    expect(await (await ring(e164)).text()).toContain("<Hangup/>");
  });

  test("outgoing calls need the minimum, and are cut off when the credits would run out", async () => {
    const { scope, agentId } = await answeringNumber();
    const call = { to: "+919848012345", consent: true as const };
    await drainTo(scope, 299);
    expect((await placeCall(scope, agentId, call)).error).toContain(
      "Add credits",
    );
    await topUp(scope, 701); // 1,000 paise: 6 whole minutes at 150
    expect(await placeCall(scope, agentId, call)).toHaveProperty("callId");
    const placed = vobiz.state.calls.filter((c) => c.path.endsWith("/Call/"));
    expect(placed).toHaveLength(1);
    expect(placed[0]!.body).toMatchObject({ time_limit: 360 });
    vi.stubEnv("CALL_PRICE_PAISE_PER_MINUTE", "");
    expect((await placeCall(scope, agentId, call)).error).toContain(
      "CALL_PRICE_PAISE_PER_MINUTE",
    );
  });

  test("calls on a workspace's own Vobiz account and browser test calls are never charged", async () => {
    const own = await newScope();
    expect(
      await connectVobiz(own, {
        authId: "MA_OWN03",
        authToken: "own-token-123456",
      }),
    ).toEqual({});
    await topUp(own, 10_000);
    const managedLine = await verified();
    for (const [scope, channel] of [
      [own, "phone"],
      [managedLine, "browser"],
    ] as const)
      await withOrg(scope.organizationId, (tx) =>
        chargeCallMinutes(
          tx,
          scope.organizationId,
          {
            id: randomUUID(),
            channel,
            connectedAt: new Date(Date.now() - 600_000),
          },
          new Date(),
        ),
      );
    expect(await creditBalance(own)).toBe(10_000);
    expect(await creditBalance(managedLine)).toBe(100_000);
  });

  test("spending up to a key is idempotent", async () => {
    const scope = await verified(500);
    const movement = {
      organizationId: scope.organizationId,
      paise: 300,
      kind: "call_minutes" as const,
      key: "call_minutes:x",
    };
    expect(await spendCreditsUpTo(movement)).toEqual({
      spentPaise: 300,
      duplicate: false,
    });
    expect(await spendCreditsUpTo(movement)).toEqual({
      spentPaise: 300,
      duplicate: true,
    });
    expect(
      await spendCreditsUpTo({ ...movement, key: "call_minutes:y" }),
    ).toEqual({
      spentPaise: 200,
      duplicate: false,
    });
    expect(
      await spendCreditsUpTo({ ...movement, key: "call_minutes:z" }),
    ).toEqual({
      spentPaise: 0,
      duplicate: false,
    });
    expect(await creditBalance(scope)).toBe(0);
  });
});

const callRow = async (scope: OrgScope, id: string) =>
  (
    await withOrg(scope.organizationId, (tx) =>
      tx.select().from(calls).where(eq(calls.id, id)),
    )
  )[0]!;
/** Moves a call's start (and, if given, its connection) to this many minutes ago. */
const age = (
  scope: OrgScope,
  id: string,
  minutes: number,
  connected?: number,
) =>
  withOrg(scope.organizationId, (tx) =>
    tx
      .update(calls)
      .set({
        startedAt: new Date(Date.now() - minutes * 60_000),
        ...(connected !== undefined && {
          connectedAt: new Date(Date.now() - connected * 60_000),
        }),
      })
      .where(eq(calls.id, id)),
  );
const PLACE = { to: "+919848012345", consent: true as const };
const placedRequests = () =>
  vobiz.state.calls.filter((c) => c.path.endsWith("/Call/"));

/** Vobiz's signed callback to `url` (with our query, if it has one), as the sub-account. */
const callback = (
  route: (request: Request) => Promise<Response>,
  url: string,
  fields: Record<string, string>,
) =>
  route(
    new Request(url.replace(BASE, "http://internal:3000"), {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        ...signCallback(url.split("?")[0]!, SUB_TOKEN, nonce()),
      },
      body: new URLSearchParams(fields).toString(),
    }),
  );

describe("calls with no connection recorded, on a number from us", () => {
  /** An incoming call that was answered, with no connection recorded, and credits for exactly one call: 500 paise. */
  async function waiting() {
    const line = await answeringNumber();
    const uuid = randomUUID();
    const xml = await (await ring(line.e164, uuid)).text();
    await spendCredits({
      organizationId: line.scope.organizationId,
      paise: (await creditBalance(line.scope)) - 500, // a call needs 300 free
      kind: "adjustment",
      key: "leave-500",
    });
    const { sid: id } = readSessionToken(xml.match(/token=([^<]+)</)![1])!;
    return { ...line, uuid, id };
  }

  test("at 9 minutes one holds back credits, except from its own retry", async () => {
    const { scope, e164, agentId, uuid, id } = await waiting();
    await age(scope, id, 9);
    expect((await placeCall(scope, agentId, PLACE)).error).toContain(
      "Add credits",
    );
    expect(await (await ring(e164)).text()).toContain("<Hangup/>");
    expect(await (await ring(e164, uuid)).text()).toContain("<Stream");
  });

  test("at 11 minutes it holds nothing back", async () => {
    const { scope, agentId, id } = await waiting();
    await age(scope, id, 11);
    expect(await placeCall(scope, agentId, PLACE)).toHaveProperty("callId");
    expect(placedRequests()[0]!.body).toMatchObject({ time_limit: 180 }); // all 500 paise: 3 whole minutes
  });

  test("a connected call holds back credits however old it is, and is never closed", async () => {
    const { scope, e164, agentId, id } = await waiting();
    for (const minutes of [11, 16, 256]) {
      await age(scope, id, minutes, minutes - 1);
      expect((await placeCall(scope, agentId, PLACE)).error).toContain(
        "Add credits",
      );
      expect(await (await ring(e164)).text()).toContain("<Hangup/>");
      expect((await callRow(scope, id)).status).toBe("in_progress");
    }
  });

  test.each(["incoming", "placed"])(
    "a refused %s call closes them too, for free: unanswered after 15 minutes, incoming after 4 hours 15; a late hang-up changes nothing",
    async (kind) => {
      const { scope, e164, agentId, uuid, id } = await waiting();
      await age(scope, id, 20); // holds nothing back now
      const { callId: unanswered } = await placeCall(scope, agentId, PLACE);
      await spendCredits({
        organizationId: scope.organizationId,
        paise: 400,
        kind: "adjustment",
        key: "leave-100", // no call can start now
      });
      const refused = async () =>
        kind === "incoming"
          ? expect(await (await ring(e164)).text()).toContain("<Hangup/>")
          : expect((await placeCall(scope, agentId, PLACE)).error).toContain(
              "Add credits",
            );

      await age(scope, unanswered!, 14);
      await refused();
      expect((await callRow(scope, unanswered!)).status).toBe("in_progress");
      await age(scope, unanswered!, 16);
      await refused();
      expect((await callRow(scope, unanswered!)).status).toBe("failed");

      await age(scope, id, 254.5);
      await refused();
      expect((await callRow(scope, id)).status).toBe("in_progress");
      await age(scope, id, 256);
      await refused();

      const closed = await callRow(scope, id);
      expect(closed).toMatchObject({
        status: "failed",
        connectedAt: null,
        endedAt: expect.any(Date),
        failureReason: expect.stringContaining("No connection or hang-up"),
      });
      await callback(hangupRoute, `${BASE}/api/telephony/vobiz/hangup`, {
        CallUUID: uuid,
        To: e164,
      });
      expect(await callRow(scope, id)).toEqual(closed);
      expect(await creditBalance(scope)).toBe(100);
    },
  );
});

test("a live call on a number from us whose start report was lost isn't closed by another call; its hang-up ends it, uncharged", async () => {
  const { scope, e164, agentId } = await answeringNumber();
  const before = await creditBalance(scope);
  const uuid = randomUUID();
  const xml = await (await ring(e164, uuid)).text();
  const token = xml.match(/token=([^<]+)</)![1]!;
  const { sid: id } = readSessionToken(token)!;
  await age(scope, id, 20);
  expect(await placeCall(scope, agentId, PLACE)).toHaveProperty("callId");

  expect(
    await runtimeSession(
      new NextRequest("http://localhost:3000/api/runtime/tools/x/execute", {
        headers: { authorization: `Bearer ${token}` },
      }),
    ),
  ).toBeDefined();
  await callback(hangupRoute, `${BASE}/api/telephony/vobiz/hangup`, {
    CallUUID: uuid,
    To: e164,
  });
  expect(await callRow(scope, id)).toMatchObject({
    status: "ended",
    connectedAt: null,
    failureReason: null,
  });
  expect(await creditBalance(scope)).toBe(before);
});

describe("a placed call Vobiz doesn't confirm, on a number from us", () => {
  const replies: [string, () => Promise<Response>][] = [
    ["no reply", () => Promise.reject(new TypeError("fetch failed"))],
    ["a 500", async () => new Response(null, { status: 500 })],
    ["a 503", async () => new Response(null, { status: 503 })],
  ];

  test.each(
    replies.flatMap(([what, reply]) =>
      ["during the request", "later"].map((when) => ({ what, when, reply })),
    ),
  )(
    "$what, answered $when: the agent takes the call, and it's charged once",
    async ({ when, reply }) => {
      const { scope, agentId } = await answeringNumber();
      const before = await creditBalance(scope);
      const uuid = randomUUID();
      const pickUp = async () =>
        (
          await callback(
            answer,
            String(placedRequests()[0]!.body!.answer_url),
            { CallUUID: uuid },
          )
        ).text();
      let xml = "";
      vobiz.state.placing = async () => {
        if (when === "during the request") xml = await pickUp();
        return reply();
      };

      expect(await placeCall(scope, agentId, PLACE)).toEqual({
        error: expect.stringMatching(
          /didn't confirm the call.*may still ring.*check Calls/i,
        ),
      });
      if (when === "later") xml = await pickUp();

      const token = xml.match(/token=([^<]+)</)?.[1];
      const id = readSessionToken(token)?.sid ?? "";
      expect(id).not.toBe(""); // it streamed to the agent
      expect(await callRow(scope, id)).toMatchObject({
        status: "in_progress",
        providerCallId: uuid,
        endedAt: null,
        failureReason: null,
      });
      const connected = await reportStart(
        new NextRequest("http://localhost:3000/api/runtime/call", {
          method: "POST",
          headers: { authorization: `Bearer ${token}` },
          body: JSON.stringify({ mode: "voice", channel: "phone" }),
        }),
      );
      expect(connected.status).toBe(200); // the check every tool request gets too

      await age(scope, id, 2, 61 / 60); // connected 61 seconds ago
      const { hangup_url } = placedRequests()[0]!.body!;
      for (let i = 0; i < 2; i++)
        await callback(hangupRoute, String(hangup_url), { CallUUID: uuid });
      expect((await callRow(scope, id)).status).toBe("ended");
      expect(await creditBalance(scope)).toBe(before - 2 * 150);

      expect(placedRequests()).toHaveLength(1); // never placed again
      const audits = await withOrg(scope.organizationId, (tx) =>
        tx
          .select()
          .from(auditLogs)
          .where(eq(auditLogs.action, "telephony.call_placed")),
      );
      expect(audits).toEqual([]);
    },
  );
});

describe("second review", () => {
  test("two outgoing calls started at once each get only their share of the balance", async () => {
    const { scope, agentId } = await answeringNumber();
    await spendCredits({
      organizationId: scope.organizationId,
      paise: (await creditBalance(scope)) - 1_000, // 6 minutes at 150; each call holds back 300
      kind: "adjustment",
      key: "drain-two",
    });
    const call = { to: "+919848012345", consent: true as const };
    const results = await Promise.all([
      placeCall(scope, agentId, call),
      placeCall(scope, agentId, call),
    ]);
    expect(results.every((r) => r.callId)).toBe(true);
    const limits = vobiz.state.calls
      .filter((c) => c.path.endsWith("/Call/"))
      .map((c) => c.body!.time_limit)
      .sort();
    expect(limits).toEqual([240, 360]); // 1,000 then 700 paise free, not 1,000 twice
    await placeCall(scope, agentId, call); // 400 free: 2 minutes
    expect((await placeCall(scope, agentId, call)).error).toContain(
      "Add credits",
    ); // 100 free
  });

  test("a call whose hang-up never came is closed by the daily job, charged only for the time we know of", async () => {
    const { scope, e164 } = await answeringNumber();
    const uuid = randomUUID();
    const xml = await (await ring(e164, uuid)).text();
    const session = readSessionToken(xml.match(/token=([^<]+)</)![1])!;
    const connected = new Date(Date.now() - 5 * 60 * 60 * 1000);
    await withOrg(scope.organizationId, (tx) =>
      tx
        .update(calls)
        .set({
          connectedAt: connected,
          transfer: {
            state: "answered",
            started_at: new Date(
              connected.getTime() + 10 * 60_000,
            ).toISOString(),
            destination: "••••1234",
            team: null,
            first_reported: true,
          },
        })
        .where(eq(calls.id, session.sid)),
    );
    const before = await creditBalance(scope);
    // A fresh one isn't touched.
    const fresh = await answered(60);
    const summary = await renewDueNumbers();
    expect(summary.calls_closed).toBeGreaterThanOrEqual(1);
    const [row] = await withOrg(scope.organizationId, (tx) =>
      tx.select().from(calls).where(eq(calls.id, session.sid)),
    );
    expect(row).toMatchObject({
      status: "ended",
      failureReason: expect.stringContaining("daily check"),
    });
    expect(row!.endedAt!.getTime() - connected.getTime()).toBe(10 * 60_000);
    expect(await creditBalance(scope)).toBe(before - 10 * 150);
    const [still] = await withOrg(fresh.scope.organizationId, (tx) =>
      tx.select().from(calls).where(eq(calls.id, fresh.session.sid)),
    );
    expect(still!.status).toBe("in_progress");
  });

  /** An answered incoming call whose runtime session connected `seconds` ago. */
  async function answered(seconds: number) {
    const line = await answeringNumber();
    const uuid = randomUUID();
    const xml = await (await ring(line.e164, uuid)).text();
    const session = readSessionToken(xml.match(/token=([^<]+)</)![1])!;
    await withOrg(line.scope.organizationId, (tx) =>
      tx
        .update(calls)
        .set({ connectedAt: new Date(Date.now() - seconds * 1000) })
        .where(eq(calls.id, session.sid)),
    );
    return { ...line, session };
  }
});

import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { POST as connect } from "@/app/api/runtime/telephony/voicelink/connect/route";
import { db } from "@/db";
import {
  agents,
  agentVersions,
  auditLogs,
  creditEntries,
  phoneNumbers,
  telephonyAccounts,
  users,
  voicelinkFreedDids,
} from "@/db/schema";
import { createAgent } from "@/server/agents/agents";
import { addCredits, creditBalance } from "@/server/billing/credits";
import { startingOrganization } from "@/server/organizations";
import { routeNumber } from "@/server/telephony/telephony";
import {
  releaseManagedNumber,
  renewDueNumbers,
  retryNumberSetup,
} from "@/server/telephony/numbers";
import {
  assignPhoneNumber,
  agentPhoneNumbers,
  removePhoneNumber,
} from "@/server/telephony/telephony";
import { placeCall } from "@/server/telephony/outbound";
import { syncVoicelinkNumbers } from "@/server/telephony/voicelink-sync";
import { workspaceTicket } from "@/server/telephony/voicelink-tickets";
import {
  browseVoicelink,
  buyVoicelinkNumber,
  checkVoicelinkKyc,
  pickVoicelinkNumber,
  startKycAadhaar,
  submitKycDetails,
  submitKycDocument,
  submitKycFinal,
  submitKycGst,
  submitKycPan,
  getVoicelinkLine,
  listCities,
  listStates,
  nameParts,
  voicelinkProblem,
} from "@/server/telephony/voicelink-numbers";
import {
  createClient,
  forgetVoicelinkToken,
  purchasedDidId,
} from "@/server/telephony/voicelink";
import { type OrgScope, withOrg } from "@/server/tenancy";

// VoiceLink is simulated end to end (fetch is stubbed): login, inventory, lock/channel/confirm, clients, KYC, map and
// release. Nothing leaves the test, nothing real is bought or verified.

const API = "https://app.voicelink.test/api/v1";
const PRICE_RATE = 120; // rupees a month
const MARKUP = 3_000; // paise
const PRICE = PRICE_RATE * 100 + MARKUP;
const STOCK_PRICE = 45_000; // paise, the fixed price of stock VoiceLink lists no rate for
const PAN = "ABCDE1234F";
const NAME = "Asha Verma Secret";
const ADDRESS = "42 Hidden Street";
const GST = "29ABCDE1234F1Z5";

type Call = {
  method: string;
  path: string;
  body?: Record<string, unknown>;
  query: URLSearchParams;
};

function fakeVoiceLink() {
  const state = {
    calls: [] as Call[],
    fail: new Map<string, number>(), // "confirm" -> HTTP status (0: no answer)
    takenEmails: new Set<string>(),
    clientIds: 0,
    logins: 0,
    reject401Once: false,
    noChannels: false,
    dids: new Map<
      string,
      {
        id: number;
        type: number;
        number: string;
        rate: number;
        available: boolean;
      }
    >(),
    bought: new Set<string>(), // DID ids the reseller owns
    stock: new Map<
      string,
      { number: string; rate?: number; type?: number; client?: number }
    >(), // numbers already on the reseller account; `client` once mapped
    namesClients: true, // whether the purchased list says which client a DID is on
    released: [] as string[],
    kyc: {
      kyc_status: 0,
      kyc_status_label: "Pending",
      is_complete: false,
      current_step: "pan",
      pan_verified: false,
      aadhaar_verified: false,
      gst_verified: false,
    } as Record<string, unknown>,
    profile: { channels: { available: 0, total: 5 } } as unknown, // the reseller's pool; -1s when unlimited
    bots: [] as Record<string, unknown>[],
    routings: [] as Record<string, unknown>[],
    updates: [] as Record<string, unknown>[], // client/update bodies
    stepReply: {} as Record<string, unknown>, // a KYC step's data, by its last path segment
    rates: new Map<string, unknown>(), // a DID id -> the raw monthly_rate to list
    purchasedPageSize: 0, // > 0: the purchased list is served this many a page
    clients: [] as ({ id: number; email: string; username: string } & Record<
      string,
      unknown
    >)[],
    mapped: [] as Record<string, unknown>[],
    channels: [] as number[],
    formSeen: undefined as FormData | undefined,
  };
  const ok = (data: unknown, status = 200) =>
    Response.json({ data, status: true, message: "ok" }, { status });
  const no = (status: number, message = "no", errors?: unknown) =>
    Response.json(
      { data: errors ? { errors } : null, status: false, message, errors },
      { status },
    );
  const fetch = vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    const method = init?.method ?? "GET";
    const path = url.pathname.replace("/api/v1", "");
    const isForm = init?.body instanceof FormData;
    const body =
      init?.body && !isForm ? JSON.parse(String(init.body)) : undefined;
    if (isForm) state.formSeen = init!.body as FormData;
    state.calls.push({ method, path, body, query: url.searchParams });
    if (path === "/auth/login") {
      state.logins++;
      return body.username === "reseller" && body.password === "pw-secret"
        ? ok({ access_token: `tok-${state.logins}-0123456789` })
        : no(401);
    }
    const bearer = new Headers(init?.headers).get("authorization");
    if (state.reject401Once) {
      state.reject401Once = false;
      return no(401, "Unauthenticated");
    }
    if (!bearer?.startsWith("Bearer tok-")) return no(401);
    const step = path.split("/").pop()!;
    const failure = state.fail.get(step);
    if (failure !== undefined)
      return failure === 0
        ? Promise.reject(new Error("timeout"))
        : no(failure, "x");
    if (path === "/reseller/did-types")
      return ok([
        { id: 1, name: "Toll-Free", requires_request: 0 },
        { id: 2, name: "Mobile", requires_request: 0 },
        { id: 3, name: "Landline", requires_request: 0 },
        { id: 9, name: "Special", requires_request: 1 },
      ]);
    if (path === "/reseller/purchase/dids") {
      const type = Number(url.searchParams.get("type"));
      const search = url.searchParams.get("number") ?? "";
      const items = [...state.dids.values()].filter(
        (d) =>
          d.type === type &&
          d.available &&
          !state.bought.has(String(d.id)) &&
          d.number.includes(search),
      );
      return ok({
        data: items.map((d) => ({
          id: d.id,
          did_type: d.type,
          did_number: d.number.slice(3),
          type_label: "Mobile",
          expiry_date: "2027-01-01",
          total_price: d.rate,
          country_code: "+91",
          monthly_rate: state.rates.has(String(d.id))
            ? state.rates.get(String(d.id))
            : String(d.rate),
        })),
        last_page: 1,
      });
    }
    if (path === "/reseller/purchase/lock-did") {
      const d = state.dids.get(String(body!.did_ids[0]));
      if (!d || !d.available) return no(422, "DID not available");
      return ok({
        order_id: `ORD-${d.id}`,
        locked_dids: [
          {
            did_id: d.id,
            did_number: d.number.slice(3),
            total_price: d.rate,
            monthly_rate: d.rate,
          },
        ],
      });
    }
    if (path === "/reseller/purchase/add-channel") return ok({});
    if (path === "/reseller/purchase/confirm") {
      const id = String(body!.order_id).replace("ORD-", "");
      state.bought.add(id);
      return ok({ total: 1, order_number: "N1", purchase_order_id: 7 });
    }
    if (path === "/reseller/did/purchased") {
      const all = [...state.bought].map((id) => {
        const d = state.dids.get(id)!;
        return {
          id: d.id,
          did_number: d.number.slice(3),
          country_code: "+91",
        };
      });
      for (const [id, d] of state.stock)
        all.push({
          id: Number(id),
          did_number: d.number.slice(3),
          country_code: "+91",
          ...(state.namesClients && { client_id: d.client ?? null }),
        });
      const size = state.purchasedPageSize;
      const page = Number(url.searchParams.get("page") ?? 1);
      return size
        ? ok({
            data: all.slice((page - 1) * size, page * size),
            last_page: Math.max(1, Math.ceil(all.length / size)),
          })
        : ok({ data: all });
    }
    if (path === "/reseller/clients")
      return ok({
        data: state.clients.filter((c) =>
          c.email.includes(url.searchParams.get("search") ?? ""),
        ),
      });
    if (path === "/reseller/client/available-dids")
      return ok(
        [...state.stock]
          .filter(([, d]) => !d.client)
          .map(([id, d]) => ({
            id: Number(id),
            did_number: d.number.slice(3),
            did_type: d.type,
            monthly_rate: d.rate === undefined ? null : String(d.rate),
            user_status: 1,
          })),
      );
    if (path === "/reseller/did/reassign") {
      const d = state.stock.get(String(body!.did_id));
      if (!d?.client) return no(422, "DID is not mapped");
      d.client = Number(body!.client_id);
      return ok({});
    }
    if (path === "/reseller/client/create") {
      if (state.noChannels)
        return no(422, "Channel count cannot exceed available channels (0).");
      if (state.takenEmails.has(String(body!.email)))
        return no(422, "The email has already been taken.", {
          email: ["taken"],
        });
      const id = ++state.clientIds + 1000;
      state.clients.push({
        id,
        email: String(body!.email),
        username: String(body!.username),
      });
      return ok({ client_id: id });
    }
    if (path.startsWith("/reseller/client/update/")) {
      state.updates.push(body!);
      state.channels.push(Number(body!.channel_count));
      return ok({});
    }
    if (path === "/reseller/profile") return ok(state.profile);
    if (path === "/add_lead") return ok({ outbound_queue_id: 7 });
    if (path === "/state/list")
      return ok([
        { id: 1, name: "Maharashtra" },
        { id: 2, name: "Karnataka" },
      ]);
    if (path === "/city/list")
      return ok(
        url.searchParams.get("state_id") === "1"
          ? [{ id: 11, name: "Pune" }]
          : [{ id: 21, name: "Bengaluru" }],
      );
    if (path === "/reseller/client/map-did") {
      state.mapped.push(body!);
      const d = state.stock.get(String(body!.did_id));
      if (d?.client) return no(422, "DID already mapped");
      if (d) d.client = Number(body!.client_id);
      return ok({});
    }
    if (path === "/websocket-bot/list")
      return ok(
        state.bots.filter(
          (b) => String(b.client_id) === url.searchParams.get("client_id"),
        ),
      );
    if (path === "/websocket-bot/create") {
      const id = 5 + state.bots.length;
      state.bots.push({ id, ...body });
      return ok({ id });
    }
    if (path.startsWith("/websocket-bot/update/")) {
      const bot = state.bots.find(
        (b) => String(b.id) === path.split("/").pop(),
      );
      Object.assign(bot ?? {}, body);
      return ok({});
    }
    if (path === "/call-routing/list") return ok(state.routings);
    if (path === "/call-routing/create") {
      state.routings.push({ id: 9 + state.routings.length, ...body });
      return ok({ id: 9 });
    }
    if (path.startsWith("/call-routing/update/")) return ok({});
    if (path === "/reseller/did/release") {
      state.released.push(String(body!.did_number));
      return ok({
        released_did_numbers: [String(body!.did_number)],
        invalid_did_numbers: [],
      });
    }
    if (path === "/reseller/kyc/status") return ok(state.kyc);
    if (path.startsWith("/reseller/kyc/"))
      return step === "step-3-aadhaar-init"
        ? ok({ redirect_url: "https://digilocker.example/start" })
        : ok(state.stepReply[step] ?? {});
    return no(404);
  });
  return { state, fetch };
}

let vl: ReturnType<typeof fakeVoiceLink>;
let logs: string[] = [];
let seq = 0;

const addDid = (type = 2, available = true) => {
  const id = 500 + ++seq;
  const number = `+9190${String(10_000_000 + seq)}`;
  vl.state.dids.set(String(id), {
    id,
    type,
    number,
    rate: PRICE_RATE,
    available,
  });
  return { id: String(id), number };
};

beforeEach(() => {
  // Tests never read the repo's real .env: everything they depend on is set here.
  vi.stubEnv("PUBLIC_BASE_URL", "https://app.example.com");
  vi.stubEnv("RUNTIME_PUBLIC_URL", "https://voice.example.com");
  vi.stubEnv("RUNTIME_SECRET", "r".repeat(40));
  vi.stubEnv("VOICELINK_API_URL", API);
  vi.stubEnv("VOICELINK_USERNAME", "reseller");
  vi.stubEnv("VOICELINK_PASSWORD", "pw-secret");
  vi.stubEnv("VOICELINK_PRICE_MARKUP_PAISE", String(MARKUP));
  vi.stubEnv("VOICELINK_STOCK_PRICE_PAISE", String(STOCK_PRICE));
  vi.stubEnv("VOICELINK_FALLBACK_EMAIL", "founder@gmail.com");
  // every plan setting is pinned: an empty or missing one would be read from the repo's real .env
  vi.stubEnv("VOICELINK_CLIENT_PLAN_TYPE", "unlimited");
  vi.stubEnv("VOICELINK_CLIENT_PULSE_SECONDS", "60");
  vi.stubEnv("VOICELINK_CLIENT_INBOUND_RATE", "0");
  vi.stubEnv("VOICELINK_CLIENT_OUTBOUND_RATE", "0");
  vi.stubEnv("VOICELINK_CLIENT_NEGATIVE_THRESHOLD", "0");
  vi.stubEnv("VOICELINK_CLIENT_CPS", "1");
  forgetVoicelinkToken();
  vl = fakeVoiceLink();
  vi.stubGlobal("fetch", vl.fetch);
  logs = [];
  for (const level of ["log", "info", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation(
      (...a) => void logs.push(a.map(String).join(" ")),
    );
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

let ownerEmail = "";
async function newScope(role = "owner"): Promise<OrgScope> {
  ownerEmail = `${randomUUID()}@example.com`;
  const [user] = await db
    .insert(users)
    .values({ name: "Asha", email: ownerEmail })
    .returning({ id: users.id });
  return { userId: user!.id, ...(await startingOrganization(user!.id)), role };
}
const topUp = (s: OrgScope, paise: number) =>
  addCredits({
    organizationId: s.organizationId,
    paise,
    kind: "topup",
    key: `topup:${randomUUID()}`,
  });
const account = async (s: OrgScope) =>
  (
    await withOrg(s.organizationId, (tx) =>
      tx
        .select()
        .from(telephonyAccounts)
        .where(eq(telephonyAccounts.provider, "voicelink")),
    )
  )[0]!;
const numberRows = (s: OrgScope) =>
  withOrg(s.organizationId, (tx) => tx.select().from(phoneNumbers));
const paths = () => vl.state.calls.map((c) => c.path);
const called = (p: string) => vl.state.calls.filter((c) => c.path === p);

/** A workspace that picked a number and whose KYC VoiceLink has verified, with credits. */
async function verified(credits = 100_000) {
  const scope = await newScope();
  const did = addDid();
  expect(await pickVoicelinkNumber(scope, did.id)).toMatchObject({
    emailed: true,
  });
  vl.state.kyc = {
    ...vl.state.kyc,
    kyc_status: 1,
    kyc_status_label: "Verified",
    is_complete: true,
    pan_verified: true,
    aadhaar_verified: true,
    current_step: "complete",
  };
  expect((await checkVoicelinkKyc(scope))?.status).toBe("completed");
  if (credits) await topUp(scope, credits);
  return { scope, did };
}

describe("inventory", () => {
  test("lists the whole inventory with our price, skipping types that need a request, and pages", async () => {
    const scope = await newScope();
    const a = addDid(2);
    addDid(1);
    const r = await browseVoicelink(scope, "2", "", 1);
    expect(r).toMatchObject({ more: false });
    if ("error" in r) throw new Error(r.error);
    expect(r.types.map((t) => t.name)).toEqual([
      "Toll-Free",
      "Mobile",
      "Landline",
    ]);
    expect(r.numbers).toEqual([
      { id: a.id, number: a.number, typeLabel: "Mobile", paise: PRICE },
    ]);
    const q = called("/reseller/purchase/dids")[0]!.query;
    expect(Object.fromEntries(q)).toMatchObject({
      country_code: "+91",
      type: "2",
      months: "1",
      page: "1",
    });
    expect(
      (
        (await browseVoicelink(scope, "1", a.number.slice(-4), 1)) as {
          numbers: unknown[];
        }
      ).numbers,
    ).toHaveLength(0);
  });

  test("members who aren't owners or admins can't browse, and a missing setup says so", async () => {
    expect(await browseVoicelink(await newScope("member"), "2", "")).toEqual({
      error: expect.stringContaining("owners and admins"),
    });
    vi.stubEnv("VOICELINK_PASSWORD", "");
    expect(voicelinkProblem()).toContain("VOICELINK_USERNAME");
    expect(await browseVoicelink(await newScope(), "2", "")).toEqual({
      error: expect.stringContaining("aren't set up"),
    });
  });

  test("logs in once, reuses the token, and logs in again once on a 401", async () => {
    const scope = await newScope();
    await browseVoicelink(scope, "2", "");
    await browseVoicelink(scope, "2", "");
    expect(vl.state.logins).toBe(1);
    vl.state.reject401Once = true;
    expect(await browseVoicelink(scope, "2", "")).toHaveProperty("numbers");
    expect(vl.state.logins).toBe(2);
  });
});

describe("picking a number and the silent client", () => {
  test("locks the number, then opens the client with the owner's email and a random password nobody keeps", async () => {
    const scope = await newScope();
    const did = addDid();
    expect(await pickVoicelinkNumber(scope, did.id)).toEqual({ emailed: true });
    expect(paths().indexOf("/reseller/purchase/lock-did")).toBeLessThan(
      paths().indexOf("/reseller/client/create"),
    );
    expect(called("/reseller/purchase/lock-did")[0]!.body).toMatchObject({
      did_ids: [Number(did.id)],
      months: 1,
    });
    const create = called("/reseller/client/create")[0]!.body!;
    expect(create).toMatchObject({
      email: ownerEmail,
      is_active: 1,
      channel_count: 1,
      wallet_bypass: 1,
      plan_type: "unlimited",
    });
    expect(String(create.password).length).toBeGreaterThanOrEqual(8);
    expect(create).not.toHaveProperty("pulse_seconds"); // unlimited plan: no rates
    // the channel VoiceLink demands at creation goes straight back to the pool
    expect(called("/reseller/client/update/1001")[0]!.body).toMatchObject({
      channel_count: 0,
    });
    const row = await account(scope);
    expect(row).toMatchObject({
      provider: "voicelink",
      authId: "1001",
      accountEmail: ownerEmail,
      pickedNumber: did.number,
      kycStatus: "none",
    });
    expect(JSON.stringify(row)).not.toContain(String(create.password));
    expect(await creditBalance(scope)).toBe(0); // nothing charged
    expect(called("/reseller/purchase/confirm")).toHaveLength(0);
  });

  test("no free channel in our pool says so instead of 'couldn't be reached'", async () => {
    const scope = await newScope();
    vl.state.noChannels = true;
    expect(await pickVoicelinkNumber(scope, addDid().id)).toEqual({
      error: expect.stringContaining("no free VoiceLink call channel"),
    });
    expect(await account(scope)).toBeUndefined();
  });

  test("a taken email falls back to the founder's address with a +ws tag; without one it says so", async () => {
    const scope = await newScope();
    vl.state.takenEmails.add(ownerEmail);
    await pickVoicelinkNumber(scope, addDid().id);
    const tag = scope.organizationId.replace(/-/g, "").slice(0, 8);
    expect(called("/reseller/client/create").map((c) => c.body!.email)).toEqual(
      [ownerEmail, `founder+ws${tag}@gmail.com`],
    );
    expect((await account(scope)).accountEmail).toBe(
      `founder+ws${tag}@gmail.com`,
    );

    const other = await newScope();
    vl.state.takenEmails.add(ownerEmail);
    vi.stubEnv("VOICELINK_FALLBACK_EMAIL", "");
    expect((await pickVoicelinkNumber(other, addDid().id)).error).toContain(
      "VOICELINK_FALLBACK_EMAIL",
    );
  });

  test("a number someone else took is refused; limited plans send their rates", async () => {
    const scope = await newScope();
    const gone = addDid(2, false);
    expect((await pickVoicelinkNumber(scope, gone.id)).error).toBe(
      "That number was just taken. Pick another.",
    );
    expect(
      await withOrg(scope.organizationId, (tx) =>
        tx.select().from(telephonyAccounts),
      ),
    ).toHaveLength(0);
    vi.stubEnv("VOICELINK_CLIENT_PLAN_TYPE", "limited");
    vi.stubEnv("VOICELINK_CLIENT_INBOUND_RATE", "0.5");
    await pickVoicelinkNumber(scope, addDid().id);
    expect(called("/reseller/client/create")[0]!.body).toMatchObject({
      plan_type: "limited",
      pulse_seconds: 60,
      inbound_rate: 0.5,
    });
  });

  test("a second pick replaces the first without opening another client", async () => {
    const scope = await newScope();
    await pickVoicelinkNumber(scope, addDid().id);
    const second = addDid();
    expect(await pickVoicelinkNumber(scope, second.id)).toEqual({});
    expect((await account(scope)).pickedNumber).toBe(second.number);
    expect(called("/reseller/client/create")).toHaveLength(1);
  });
});

describe("KYC passes straight through", () => {
  test("each step calls its endpoint with the client id; nothing is stored or logged", async () => {
    const scope = await newScope();
    await pickVoicelinkNumber(scope, addDid().id);
    const details = {
      terms: true,
      accountType: "individual",
      fullName: NAME,
      phone: "9876543210",
      billingAddress: ADDRESS,
      state: "Maharashtra",
      city: "Pune",
      pincode: "411001",
    };
    expect(await submitKycDetails(scope, details)).toEqual({});
    expect(await submitKycPan(scope, { holder: NAME, number: PAN })).toEqual(
      {},
    );
    expect(await submitKycGst(scope, { gst: GST })).toEqual({});
    expect(await startKycAadhaar(scope)).toEqual({
      redirect: "https://digilocker.example/start",
    });
    expect(await submitKycFinal(scope)).toEqual({});
    const file = new File(["%PDF-1.4"], "pan.pdf", { type: "application/pdf" });
    expect(await submitKycDocument(scope, "pan", file)).toEqual({});

    const by = (p: string) => called(`/reseller/kyc/${p}`)[0]!.body!;
    expect(by("step-1-register-details")).toMatchObject({
      client_id: "1001",
      term_and_condition: true,
      account_type: "individual",
      full_name: NAME,
      billing_address: ADDRESS,
      state: "Maharashtra",
      city: "Pune",
      pincode: "411001",
    });
    expect(by("step-2-pan-verify")).toMatchObject({
      client_id: "1001",
      pan_holder_name: NAME,
      pan_number: PAN,
    });
    expect(by("step-4-gst-verify")).toMatchObject({
      client_id: "1001",
      gst_number: GST,
    });
    expect(by("step-3-aadhaar-init")).toMatchObject({ client_id: "1001" });
    expect(String(by("step-3-aadhaar-init").redirect_url)).toMatch(
      /\/settings\/phone-line\/voicelink-return$/,
    );
    expect(by("final-submit")).toMatchObject({ client_id: "1001" });
    expect(vl.state.formSeen!.get("client_id")).toBe("1001");
    expect(vl.state.formSeen!.get("document_type")).toBe("pan");

    // After every step, the status is re-read for its step label only.
    expect(called("/reseller/kyc/status").length).toBeGreaterThanOrEqual(5);
    const everything = JSON.stringify([
      await withOrg(scope.organizationId, (tx) =>
        tx.select().from(telephonyAccounts),
      ),
      await withOrg(scope.organizationId, (tx) => tx.select().from(auditLogs)),
      await withOrg(scope.organizationId, (tx) =>
        tx.select().from(creditEntries),
      ),
    ]);
    for (const secret of [PAN, NAME, ADDRESS, GST, "9876543210", "411001"]) {
      expect(everything).not.toContain(secret);
      expect(logs.join("\n")).not.toContain(secret);
    }
  });

  test("a refusal shows VoiceLink's message, and logs only the status", async () => {
    const scope = await newScope();
    await pickVoicelinkNumber(scope, addDid().id);
    vl.state.fail.set("step-2-pan-verify", 422);
    const r = await submitKycPan(scope, { holder: NAME, number: PAN });
    expect(r.error).toBe("x");
    const log = logs.join("\n");
    expect(log).toContain("HTTP 422");
    for (const secret of [PAN, NAME]) expect(log).not.toContain(secret);
  });

  test("bad input never reaches VoiceLink, uploads are checked, and members are refused", async () => {
    const scope = await newScope();
    await pickVoicelinkNumber(scope, addDid().id);
    const before = vl.state.calls.length;
    expect(await submitKycPan(scope, { holder: "", number: "short" })).toEqual({
      error: expect.any(String),
    });
    expect(
      await submitKycDocument(
        scope,
        "pan",
        new File(["x"], "a.exe", { type: "application/x-msdownload" }),
      ),
    ).toEqual({ error: "Upload a JPG, PNG or PDF." });
    expect(
      await submitKycDocument(
        scope,
        "passport",
        new File(["x"], "a.pdf", { type: "application/pdf" }),
      ),
    ).toEqual({ error: expect.any(String) });
    expect(vl.state.calls.length).toBe(before);
    const member = { ...scope, role: "member" };
    expect(
      (await submitKycPan(member, { holder: NAME, number: PAN })).error,
    ).toContain("owners and admins");
  });

  test("status: verified only when complete; rejected is failed; anything unknown is pending and logs its shape only", async () => {
    const scope = await newScope();
    await pickVoicelinkNumber(scope, addDid().id);
    vl.state.kyc = {
      kyc_status: 7,
      kyc_status_label: "Under review",
      is_complete: false,
      current_step: "gst",
      pan_verified: 1,
      holder: PAN,
    };
    expect(await checkVoicelinkKyc(scope)).toMatchObject({
      status: "pending",
      step: "gst",
      pan: true,
    });
    expect(await account(scope)).toMatchObject({
      kycStatus: "pending",
      kycStep: "gst",
    });
    expect(logs.join("\n")).toContain("not recognised");
    expect(logs.join("\n")).not.toContain(PAN);
    vl.state.kyc = {
      kyc_status: 2,
      kyc_status_label: "Rejected",
      is_complete: false,
      current_step: "pan",
    };
    await checkVoicelinkKyc(scope);
    expect((await account(scope)).kycStatus).toBe("failed");
    vl.state.kyc = {
      kyc_status: 1,
      is_complete: true,
      kyc_status_label: "Verified",
      pan_verified: true,
      aadhaar_verified: true,
    };
    await checkVoicelinkKyc(scope);
    expect((await account(scope)).kycStatus).toBe("completed");
    vl.state.kyc = { kyc_status: 0, is_complete: false, current_step: "pan" }; // verified stays verified
    await checkVoicelinkKyc(scope);
    expect((await account(scope)).kycStatus).toBe("completed");
  });
});

describe("buying (only once KYC is verified)", () => {
  test("nothing is charged or bought before KYC passes", async () => {
    const scope = await newScope();
    await pickVoicelinkNumber(scope, addDid().id);
    await topUp(scope, 100_000);
    expect((await buyVoicelinkNumber(scope, PRICE)).error).toContain(
      "verifying",
    );
    expect(await creditBalance(scope)).toBe(100_000);
    expect(called("/reseller/purchase/confirm")).toHaveLength(0);
    expect(await numberRows(scope)).toHaveLength(0);
  });

  test("verified: checks it's still there, charges, then locks, adds a channel, confirms, raises channels and maps it", async () => {
    const { scope, did } = await verified();
    expect(await buyVoicelinkNumber(scope, PRICE)).toEqual({});
    expect(await creditBalance(scope)).toBe(100_000 - PRICE);
    const order = paths().filter((p) =>
      /lock-did|add-channel|confirm|update|map-did/.test(p),
    );
    expect(order.slice(-5)).toEqual([
      "/reseller/purchase/lock-did",
      "/reseller/purchase/add-channel",
      "/reseller/purchase/confirm",
      "/reseller/client/update/1001",
      "/reseller/client/map-did",
    ]);
    expect(called("/reseller/purchase/add-channel")[0]!.body).toMatchObject({
      channel_count: 1,
      months: 1,
      order_id: `ORD-${did.id}`,
    });
    expect(vl.state.channels).toEqual([0, 1]);
    expect(vl.state.mapped[0]).toEqual({
      did_id: Number(did.id),
      client_id: 1001,
      call_recording: 0,
      user_status: 2,
    });
    const [row] = await numberRows(scope);
    expect(row).toMatchObject({
      number: did.number,
      provider: "voicelink",
      status: "active",
      managed: true,
      monthlyPaise: PRICE,
      voicelinkDidId: did.id,
      voicelinkOrderId: `ORD-${did.id}`,
    });
    expect(row!.paidThrough!.getTime()).toBeGreaterThan(
      Date.now() + 27 * 86_400_000,
    );
    expect(await account(scope)).toMatchObject({
      pickedNumber: null,
      pickedDidId: null,
    });
  });

  test("a number gone by now charges nothing and offers similar ones", async () => {
    const { scope, did } = await verified();
    vl.state.dids.get(did.id)!.available = false;
    const similar = addDid();
    vl.state.dids.get(similar.id)!.number = `+9170${did.number.slice(-8)}`;
    const r = await buyVoicelinkNumber(scope, PRICE);
    expect(r.error).toBe("That number was just taken. Pick another.");
    expect(r.similar?.map((s) => s.id)).toEqual([similar.id]);
    expect(await creditBalance(scope)).toBe(100_000);
    expect(called("/reseller/purchase/confirm")).toHaveLength(0);
    expect((await account(scope)).pickedNumber).toBeNull();
  });

  test("the price shown is a ceiling; too few credits buys nothing", async () => {
    const { scope } = await verified(0);
    expect((await buyVoicelinkNumber(scope, PRICE - 1)).error).toContain(
      "price changed",
    );
    expect((await buyVoicelinkNumber(scope, PRICE)).error).toContain(
      "Not enough credits",
    );
    expect(await numberRows(scope)).toHaveLength(0);
    expect(called("/reseller/purchase/confirm")).toHaveLength(0);
  });

  test.each(["lock-did", "add-channel", "confirm"])(
    "a definite %s failure refunds the credits and frees the number",
    async (step) => {
      const { scope } = await verified();
      vl.state.fail.set(step, step === "lock-did" ? 422 : 400);
      const r = await buyVoicelinkNumber(scope, PRICE);
      expect(r.error).toContain("refunded");
      expect(await creditBalance(scope)).toBe(100_000);
      expect(await numberRows(scope)).toHaveLength(0);
    },
  );

  test("a confirm that doesn't answer stays pending; the daily job sets it up if VoiceLink has it, else refunds", async () => {
    const { scope, did } = await verified();
    vl.state.fail.set("confirm", 0);
    expect((await buyVoicelinkNumber(scope, PRICE)).error).toContain(
      "confirming",
    );
    expect(await creditBalance(scope)).toBe(100_000 - PRICE);
    expect((await numberRows(scope))[0]!.status).toBe("pending");
    vl.state.fail.delete("confirm");

    const now = new Date(Date.now() + 31 * 60_000);
    await renewDueNumbers(now); // VoiceLink doesn't have it: refunded
    expect(await creditBalance(scope)).toBe(100_000);
    expect(await numberRows(scope)).toHaveLength(0);

    // The same again, but the purchase did go through.
    await withOrg(scope.organizationId, (tx) =>
      tx
        .update(telephonyAccounts)
        .set({ pickedDidId: did.id, pickedNumber: did.number }),
    );
    vl.state.fail.set("confirm", 0);
    expect((await buyVoicelinkNumber(scope, PRICE)).error).toContain(
      "confirming",
    );
    vl.state.bought.add(did.id);
    vl.state.fail.delete("confirm");
    await renewDueNumbers(new Date(Date.now() + 31 * 60_000));
    expect((await numberRows(scope))[0]).toMatchObject({
      status: "active",
      voicelinkDidId: did.id,
    });
    expect(await creditBalance(scope)).toBe(100_000 - PRICE);
  });

  test("a map failure leaves it bought (Retry setup), and retrying finishes without charging again", async () => {
    const { scope } = await verified();
    vl.state.fail.set("map-did", 500);
    expect((await buyVoicelinkNumber(scope, PRICE)).error).toContain(
      "Retry setup",
    );
    const [row] = await numberRows(scope);
    expect(row!.status).toBe("setup_failed");
    vl.state.fail.delete("map-did");
    expect(await retryNumberSetup(scope, row!.id)).toEqual({});
    expect((await numberRows(scope))[0]!.status).toBe("active");
    expect(await creditBalance(scope)).toBe(100_000 - PRICE);
    expect(called("/reseller/purchase/confirm")).toHaveLength(1);
  });

  test("buying sets up the WebSocket bot and routing once; without the public URLs that step is skipped", async () => {
    const { scope } = await verified();
    expect(await buyVoicelinkNumber(scope, PRICE)).toEqual({});
    expect(called("/websocket-bot/create")).toHaveLength(1);
    expect(called("/call-routing/create")).toHaveLength(1);
    // "not a url" is unusable, and unlike "" doesn't fall back to the repo's .env
    vi.stubEnv("PUBLIC_BASE_URL", "not a url");
    vi.stubEnv("RUNTIME_PUBLIC_URL", "not a url");
    const other = await verified();
    expect(await buyVoicelinkNumber(other.scope, PRICE)).toEqual({});
    expect(called("/websocket-bot/create")).toHaveLength(1);
    expect(called("/call-routing/create")).toHaveLength(1);
  });
});

describe("answering, renewing and releasing", () => {
  const bought = async () => {
    const { scope, did } = await verified();
    expect(await buyVoicelinkNumber(scope, PRICE)).toEqual({});
    const [row] = await numberRows(scope);
    return { scope, did, id: row!.id };
  };
  const setPaidThrough = (scope: OrgScope, id: string, at: Date) =>
    withOrg(scope.organizationId, (tx) =>
      tx
        .update(phoneNumbers)
        .set({ paidThrough: at })
        .where(eq(phoneNumbers.id, id)),
    );

  test("an agent can be put on a VoiceLink number, which the agent's list labels by provider", async () => {
    const { scope, id } = await bought();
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
    expect(await assignPhoneNumber(scope, agentId, id)).toEqual({});
    const list = await agentPhoneNumbers(scope, agentId);
    expect(list.assigned).toMatchObject({ id, provider: "voicelink" });
    expect(list.managed).toBe(true);
  });

  test("renewal charges a month through the same job, once per period", async () => {
    const { scope, id } = await bought();
    await setPaidThrough(scope, id, new Date("2026-11-01T00:00:00Z"));
    const before = await creditBalance(scope);
    await renewDueNumbers(new Date("2026-11-02T00:00:00Z"));
    expect(await creditBalance(scope)).toBe(before - PRICE);
    expect((await numberRows(scope))[0]!.paidThrough!.toISOString()).toBe(
      "2026-12-01T00:00:00.000Z",
    );
    expect(called("/reseller/did/release")).toHaveLength(0);
  });

  test("unpaid on the renewal date it's released to VoiceLink and leaves the workspace", async () => {
    const { scope, did } = await verified(PRICE); // exactly one month's credits: nothing left for the rent
    expect(await buyVoicelinkNumber(scope, PRICE)).toEqual({});
    const [row] = await numberRows(scope);
    await setPaidThrough(scope, row!.id, new Date("2026-11-01T00:00:00Z"));
    await renewDueNumbers(new Date("2026-11-02T00:00:00Z"));
    expect(vl.state.released).toEqual([did.number.replace(/\D/g, "")]);
    expect(await numberRows(scope)).toHaveLength(0);
  });

  test("giving it back releases it; if VoiceLink is down it stays releasing and the job asks again", async () => {
    const { scope, id, did } = await bought();
    vl.state.fail.set("release", 500);
    expect(await releaseManagedNumber(scope, id)).toEqual({});
    expect((await numberRows(scope))[0]).toMatchObject({
      status: "releasing",
      agentId: null,
    });
    vl.state.fail.delete("release");
    await renewDueNumbers(new Date());
    expect(vl.state.released).toEqual([did.number.replace(/\D/g, "")]);
    expect(await numberRows(scope)).toHaveLength(0);
  });

  test("release treats a number VoiceLink says is invalid (already not ours) as released", async () => {
    const { scope, id } = await bought();
    // The token is cached, so the next request is the release.
    vl.fetch.mockImplementationOnce(async () =>
      Response.json({
        data: { released_did_numbers: [], invalid_did_numbers: ["x"] },
        status: true,
        message: "ok",
      }),
    );
    expect(await releaseManagedNumber(scope, id)).toEqual({});
    expect(await numberRows(scope)).toHaveLength(0);
  });
});

describe("hardening", () => {
  const boughtNumber = async () => {
    const { scope, did } = await verified();
    vl.state.fail.set("confirm", 0);
    await buyVoicelinkNumber(scope, PRICE);
    vl.state.fail.delete("confirm");
    return { scope, did };
  };

  test("a purchased list that can't be read never refunds before it's overdue; then it refunds and logs, masked", async () => {
    const { scope, did } = await boughtNumber();
    vl.state.fail.set("purchased", 500);
    await renewDueNumbers(new Date(Date.now() + 31 * 60_000));
    expect(await numberRows(scope)).toHaveLength(1);
    expect(await creditBalance(scope)).toBe(100_000 - PRICE);
    await renewDueNumbers(new Date(Date.now() + 4 * 24 * 3_600_000));
    expect(await numberRows(scope)).toHaveLength(0);
    expect(await creditBalance(scope)).toBe(100_000);
    expect(logs.join()).toContain(did.number.slice(-4));
    expect(logs.join()).not.toContain(did.number);
  });

  test("absence is proven across every page of the purchased list", async () => {
    const a = addDid();
    const b = addDid();
    vl.state.bought.add(a.id);
    vl.state.bought.add(b.id);
    vl.state.purchasedPageSize = 1;
    expect(await purchasedDidId(b.number)).toBe(b.id);
    expect(await purchasedDidId("+919000000099")).toBeNull();
    expect(called("/reseller/did/purchased").length).toBeGreaterThan(2);
  });

  test("KYC: a bare number is pending; only is_complete or a verified label verifies", async () => {
    const scope = await newScope();
    await pickVoicelinkNumber(scope, addDid().id);
    vl.state.kyc = { kyc_status: 1, kyc_status_label: "Incomplete" };
    expect((await checkVoicelinkKyc(scope))?.status).toBe("pending");
    vl.state.kyc = { kyc_status: 1, kyc_status_label: "Not verified" };
    expect((await checkVoicelinkKyc(scope))?.status).toBe("pending");
    vl.state.kyc = {
      kyc_status: 1,
      kyc_status_label: "Approved",
      is_complete: true,
      pan_verified: true,
      aadhaar_verified: true,
    };
    expect((await checkVoicelinkKyc(scope))?.status).toBe("completed");
  });

  test("terms must be ticked", async () => {
    const scope = await newScope();
    await pickVoicelinkNumber(scope, addDid().id);
    const d = {
      accountType: "individual",
      fullName: NAME,
      phone: "9876543210",
      billingAddress: ADDRESS,
    };
    expect(
      (await submitKycDetails(scope, { ...d, terms: false })).error,
    ).toContain("terms");
    expect(called("/reseller/kyc/step-1-register-details")).toHaveLength(0);
  });

  test("a null, empty or zero rate is skipped, never listed as free", async () => {
    const scope = await newScope();
    const ok = addDid();
    for (const bad of [null, "", 0, "0"]) {
      const d = addDid();
      vl.state.rates.set(d.id, bad);
    }
    const r = await browseVoicelink(scope, "2", "", 1);
    if ("error" in r) throw new Error(r.error);
    expect(r.numbers.map((n) => n.id)).toEqual([ok.id]);
  });

  test("a VoiceLink number with no rent set is unpaid at renewal, not free", async () => {
    const { scope } = await verified();
    expect(await buyVoicelinkNumber(scope, PRICE)).toEqual({});
    await withOrg(scope.organizationId, (tx) =>
      tx.update(phoneNumbers).set({ monthlyPaise: 0 }),
    );
    await renewDueNumbers(new Date(Date.now() + 40 * 24 * 3_600_000));
    expect(await numberRows(scope)).toHaveLength(0); // released, not renewed for free
    expect(called("/reseller/did/release")).toHaveLength(1);
  });

  test("two clicks on buy: the second says it's in progress, not taken", async () => {
    const { scope } = await verified();
    const [a, b] = await Promise.all([
      buyVoicelinkNumber(scope, PRICE),
      buyVoicelinkNumber(scope, PRICE),
    ]);
    const errors = [a.error, b.error].filter(Boolean).join(" ");
    expect(await numberRows(scope)).toHaveLength(1);
    expect(errors).not.toContain("just taken");
    expect(await creditBalance(scope)).toBe(100_000 - PRICE);
  });

  test("an orphan client of ours is adopted, not duplicated; a stranger's isn't", async () => {
    const scope = await newScope();
    const prefix = `ws${scope.organizationId.replace(/-/g, "").slice(0, 16)}`;
    const plan = {
      planType: "unlimited",
      pulseSeconds: 60,
      inboundRate: 0,
      outboundRate: 0,
      negativeThreshold: 0,
    };
    await createClient({
      firstName: "A",
      lastName: "B",
      username: `${prefix}ab12`,
      email: ownerEmail.toUpperCase(),
      plan,
    });
    vl.state.takenEmails.add(ownerEmail);
    expect(await pickVoicelinkNumber(scope, addDid().id)).toMatchObject({
      emailed: true,
    });
    expect(vl.state.clients).toHaveLength(1); // none opened: the orphan was adopted
    expect((await account(scope)).authId).toBe("1001");

    const other = await newScope();
    vl.state.clients.push({
      id: 2000,
      email: ownerEmail,
      username: "someone-else",
    });
    vl.state.takenEmails.add(ownerEmail);
    expect(
      (await pickVoicelinkNumber(other, addDid().id)).error ?? "",
    ).toBeDefined();
    expect((await account(other))?.authId).not.toBe("2000");
  });

  test("the founder's fallback address is never shown to the workspace", async () => {
    const scope = await newScope();
    vl.state.takenEmails.add(ownerEmail);
    expect(await pickVoicelinkNumber(scope, addDid().id)).toMatchObject({
      emailed: true,
    });
    expect((await account(scope)).accountEmail).toContain("+ws");
    const { account: shown } = await getVoicelinkLine(scope);
    expect(shown).toMatchObject({ email: null, handled: true });
  });

  test("without a markup setting the numbers aren't offered", async () => {
    vi.stubEnv("VOICELINK_PRICE_MARKUP_PAISE", "abc");
    expect(voicelinkProblem()).toContain("PRICE_MARKUP");
    vi.stubEnv("VOICELINK_PRICE_MARKUP_PAISE", "0");
    expect(voicelinkProblem()).toBeUndefined();
  });
});

describe("the spec's rules", () => {
  const botBody = () => called("/websocket-bot/create")[0]!.body!;

  test("each workspace gets its own bot with its client, alaw, no websocket api, and short ticket addresses; its DIDs route to it", async () => {
    const { scope } = await verified();
    expect(await buyVoicelinkNumber(scope, PRICE)).toEqual({});
    const org = scope.organizationId;
    expect(botBody()).toMatchObject({
      bot_name: `Voice agent (ws ${org.replace(/-/g, "").slice(0, 8)})`,
      client_id: 1001,
      websocket_api: 0,
      audio_format: "alaw",
      status: 1,
    });
    const ws = String(botBody().websocket_url);
    const hook = String(botBody().webhook_url);
    expect(ws).toMatch(
      new RegExp(
        `^wss://voice\\.example\\.com/voicelink/ws\\?w=${org}\\.[\\w-]{22}$`,
      ),
    );
    expect(hook).toBe(
      `https://app.example.com/api/telephony/voicelink/status?w=${ws.split("?w=")[1]}`,
    );
    expect(ws.length).toBeLessThanOrEqual(255);
    expect(hook.length).toBeLessThanOrEqual(255);
    expect(called("/call-routing/create")[0]!.body).toMatchObject({
      for_inbound_call: 3,
      for_outbound_call: 3,
      inbound_websocket_bot_id: 5,
      outbound_websocket_bot_id: 5,
      status: 1,
    });
    // a second number of the same workspace reuses the bot
    const second = addDid();
    await pickVoicelinkNumber(scope, second.id);
    await topUp(scope, 100_000);
    expect(await buyVoicelinkNumber(scope, PRICE)).toEqual({});
    expect(called("/websocket-bot/create")).toHaveLength(1);
    expect(called("/call-routing/create")).toHaveLength(2);
  });

  test("a free channel in the pool is used; only an empty pool buys one", async () => {
    vl.state.profile = { channels: { available: 2, total: 5 } };
    const a = await verified();
    expect(await buyVoicelinkNumber(a.scope, PRICE)).toEqual({});
    expect(called("/reseller/purchase/add-channel")).toHaveLength(0);
    expect(vl.state.channels).toEqual([0, 1]); // given back at creation, raised once bought
    vl.state.profile = { channels: { available: 0, total: 5 } };
    forgetVoicelinkToken(); // the pool is read fresh when buying; the cache is for client creation
    const b = await verified();
    expect(await buyVoicelinkNumber(b.scope, PRICE)).toEqual({});
    expect(called("/reseller/purchase/add-channel")).toHaveLength(1);
  });

  test("unlimited channels: never buys one, never sets a count, clients get allocated_cps instead", async () => {
    vi.stubEnv("VOICELINK_CLIENT_CPS", "3");
    vl.state.profile = { channels: { available: -1, total: -1 } };
    const { scope } = await verified();
    const create = called("/reseller/client/create")[0]!.body!;
    expect(create).toMatchObject({ allocated_cps: 3 });
    expect(create).not.toHaveProperty("channel_count");
    expect(await buyVoicelinkNumber(scope, PRICE)).toEqual({});
    expect(called("/reseller/purchase/add-channel")).toHaveLength(0);
    expect(called(`/reseller/client/update/1001`)).toHaveLength(0);
  });

  test("a limited account's client is created with one channel; the update sends the name and active flag", async () => {
    const { scope } = await verified();
    expect(called("/reseller/client/create")[0]!.body).toMatchObject({
      channel_count: 1,
    });
    expect(called("/reseller/client/create")[0]!.body).not.toHaveProperty(
      "allocated_cps",
    );
    expect(await buyVoicelinkNumber(scope, PRICE)).toEqual({});
    expect(vl.state.updates[1]).toMatchObject({
      first_name: expect.any(String),
      last_name: expect.any(String),
      is_active: 1,
      channel_count: 1,
    });
  });

  test("giving a number back lowers the client's channels, to 0 at the end", async () => {
    const { scope } = await verified();
    expect(await buyVoicelinkNumber(scope, PRICE)).toEqual({});
    const [row] = await numberRows(scope);
    expect(await releaseManagedNumber(scope, row!.id)).toEqual({});
    expect(await numberRows(scope)).toHaveLength(0);
    expect(vl.state.channels).toEqual([0, 1, 0]);
    expect(called("/reseller/did/release")[0]!.body).toMatchObject({
      release_mode: 1,
    });
  });

  test("names fit VoiceLink: 3 to 50 characters, single-spaced, else Workspace / Owner", () => {
    expect(nameParts("Asha Verma")).toEqual({
      firstName: "Asha",
      lastName: "Verma",
    });
    expect(nameParts("  Asha    Rao   Verma ")).toEqual({
      firstName: "Asha",
      lastName: "Rao Verma",
    });
    expect(nameParts("Al")).toEqual({
      firstName: "Workspace",
      lastName: "Owner",
    });
    expect(nameParts("")).toEqual({
      firstName: "Workspace",
      lastName: "Owner",
    });
    expect(nameParts("Asha")).toEqual({ firstName: "Asha", lastName: "Owner" });
    expect(nameParts("A B C D")).toEqual({
      firstName: "Workspace",
      lastName: "B C D",
    });
    const long = nameParts(`${"x".repeat(70)} ${"y ".repeat(60)}`);
    expect(long.firstName).toHaveLength(50);
    expect(long.lastName.length).toBeLessThanOrEqual(50);
    expect(long.lastName).toMatch(/^\S+(?: \S+)*$/);
  });

  test("an email over 50 characters goes straight to the fallback; a fallback over 50 is refused", async () => {
    const [user] = await db
      .insert(users)
      .values({ name: "Asha", email: `${"a".repeat(45)}@example.com` })
      .returning({ id: users.id });
    const scope: OrgScope = {
      userId: user!.id,
      ...(await startingOrganization(user!.id)),
      role: "owner",
    };
    expect(await pickVoicelinkNumber(scope, addDid().id)).toMatchObject({
      emailed: true,
    });
    const sent = String(called("/reseller/client/create")[0]!.body!.email);
    expect(sent).toContain("+ws");
    expect(sent.length).toBeLessThanOrEqual(50);
    expect(
      String(called("/reseller/client/create")[0]!.body!.username).length,
    ).toBeLessThanOrEqual(50);

    vi.stubEnv("VOICELINK_FALLBACK_EMAIL", `${"f".repeat(45)}@gmail.com`);
    const [user2] = await db
      .insert(users)
      .values({ name: "Asha", email: `${"b".repeat(45)}@example.com` })
      .returning({ id: users.id });
    const scope2: OrgScope = {
      userId: user2!.id,
      ...(await startingOrganization(user2!.id)),
      role: "owner",
    };
    const before = called("/reseller/client/create").length;
    expect((await pickVoicelinkNumber(scope2, addDid().id)).error).toBeTruthy();
    expect(called("/reseller/client/create")).toHaveLength(before);
  });

  test("KYC step 1 needs a state, a city and a 6-digit pincode, sent as names", async () => {
    const scope = await newScope();
    await pickVoicelinkNumber(scope, addDid().id);
    const d = {
      terms: true,
      accountType: "individual",
      fullName: NAME,
      phone: "9876543210",
      billingAddress: ADDRESS,
      state: "Maharashtra",
      city: "Pune",
      pincode: "411001",
    };
    for (const bad of [
      { ...d, state: undefined },
      { ...d, city: undefined },
      { ...d, pincode: undefined },
      { ...d, pincode: "4110" },
      { ...d, pincode: "41100a" },
    ])
      expect((await submitKycDetails(scope, bad)).error).toBeTruthy();
    expect(called("/reseller/kyc/step-1-register-details")).toHaveLength(0);
    expect(await submitKycDetails(scope, d)).toEqual({});
  });

  test("the states and cities come from VoiceLink, for managers, and are cached", async () => {
    const scope = await newScope();
    await pickVoicelinkNumber(scope, addDid().id);
    expect(await listStates(scope)).toEqual([
      { id: "1", name: "Maharashtra" },
      { id: "2", name: "Karnataka" },
    ]);
    expect(await listStates(scope)).toHaveLength(2);
    expect(called("/state/list")).toHaveLength(1);
    expect(await listCities(scope, "1")).toEqual([{ id: "11", name: "Pune" }]);
    expect(await listCities(scope, "x; drop")).toBeUndefined();
    expect(await listStates({ ...scope, role: "member" })).toBeUndefined();
  });

  test("the live selfie goes up as user_photo, as a picture only", async () => {
    const scope = await newScope();
    await pickVoicelinkNumber(scope, addDid().id);
    const photo = new File(["jpg"], "me.jpg", { type: "image/jpeg" });
    expect(await submitKycDocument(scope, "user_photo", photo)).toEqual({});
    expect(vl.state.formSeen!.get("document_type")).toBe("user_photo");
    expect(vl.state.formSeen!.get("latitude")).toBeNull();
    expect(vl.state.formSeen!.get("longitude")).toBeNull();
    const pdf = new File(["%PDF"], "me.pdf", { type: "application/pdf" });
    expect(
      (await submitKycDocument(scope, "user_photo", pdf)).error,
    ).toBeTruthy();
  });

  test("while VoiceLink hasn't said Verified, an owed selfie is the step shown", async () => {
    const scope = await newScope();
    await pickVoicelinkNumber(scope, addDid().id);
    vl.state.kyc = {
      kyc_status: 1,
      is_complete: true,
      kyc_photo_pending: true,
      current_step: "complete",
    };
    const pending = await checkVoicelinkKyc(scope);
    expect(pending).toMatchObject({
      status: "pending",
      step: "photo",
      photoPending: true,
    });
    expect((await account(scope)).kycStatus).toBe("pending");
    vl.state.kyc = {
      kyc_status: 1,
      is_complete: true,
      kyc_status_label: "Verified",
      kyc_photo_pending: false,
      pan_verified: true,
      aadhaar_verified: true,
    };
    expect((await checkVoicelinkKyc(scope))?.status).toBe("completed");
  });

  test("all steps submitted is not approval: a pending label or an unverified PAN or Aadhaar stays pending", async () => {
    const scope = await newScope();
    await pickVoicelinkNumber(scope, addDid().id);
    const done = { kyc_status: 1, is_complete: true, current_step: "complete" };
    for (const reply of [
      {
        ...done,
        pan_verified: true,
        aadhaar_verified: true,
        kyc_status_label: "Pending",
      },
      {
        ...done,
        pan_verified: true,
        aadhaar_verified: true,
        kyc_status_label: "Under review",
      },
      { ...done, pan_verified: false, aadhaar_verified: true },
      { ...done, pan_verified: true, aadhaar_verified: false },
      done,
    ]) {
      vl.state.kyc = reply;
      expect((await checkVoicelinkKyc(scope))?.status).toBe("pending");
    }
  });

  test("only VoiceLink's own status decides: Verified counts whatever the separate step flags say", async () => {
    const scope = await newScope();
    await pickVoicelinkNumber(scope, addDid().id);
    const steps = {
      pan_verified: false,
      aadhaar_verified: false,
      kyc_photo_pending: true,
      is_complete: false,
    };
    for (const label of ["Pending", "Partially Verified", "Not Verified", ""]) {
      vl.state.kyc = { ...steps, kyc_status: 1, kyc_status_label: label };
      expect((await checkVoicelinkKyc(scope))?.status).toBe("pending");
    }
    vl.state.kyc = { ...steps, kyc_status: 1, kyc_status_label: "Verified" };
    expect((await checkVoicelinkKyc(scope))?.status).toBe("completed");
    expect((await account(scope)).kycStatus).toBe("completed");
  });

  test("buying asks VoiceLink again: no longer approved means no charge and no purchase", async () => {
    const { scope } = await verified();
    const before = await creditBalance(scope);
    vl.state.kyc = { ...vl.state.kyc, kyc_status_label: "Pending" };
    expect(await buyVoicelinkNumber(scope, PRICE)).toEqual({
      error: expect.stringContaining("hasn't approved"),
    });
    expect(await creditBalance(scope)).toBe(before);
    expect(called("/reseller/purchase/confirm")).toHaveLength(0);
    expect((await account(scope)).kycStatus).toBe("pending");
  });

  test("VoiceLink's 'register' step means nothing is filled in yet, even with the selfie still owed", async () => {
    const scope = await newScope();
    await pickVoicelinkNumber(scope, addDid().id);
    vl.state.kyc = {
      kyc_status: 0,
      is_complete: false,
      kyc_photo_pending: true,
      current_step: "register",
    };
    expect(await checkVoicelinkKyc(scope)).toMatchObject({ step: "" });
    expect((await account(scope)).kycStep).toBeNull(); // so the details form shows
  });

  test("pan_match_status 3 is shown as in progress, and the flow goes on", async () => {
    const scope = await newScope();
    await pickVoicelinkNumber(scope, addDid().id);
    vl.state.stepReply["step-2-pan-verify"] = { pan_match_status: 3 };
    expect(await submitKycPan(scope, { holder: NAME, number: PAN })).toEqual({
      notice: "PAN check in progress; you can continue.",
    });
  });
});

describe("numbers from our own stock", () => {
  const addStock = (
    d: { rate?: number; type?: number; client?: number } = {},
  ) => {
    const id = String(9000 + ++seq);
    const number = `+9180${String(20_000_000 + seq)}`;
    vl.state.stock.set(id, { number, ...d });
    return { id, number };
  };
  const listed = async (s: OrgScope, type = "2", search = "") => {
    const r = await browseVoicelink(s, type, search);
    if ("error" in r) throw new Error(r.error);
    return r.numbers;
  };
  const verifyKyc = async (s: OrgScope) => {
    vl.state.kyc = {
      ...vl.state.kyc,
      is_complete: true,
      kyc_status_label: "Fully Verified",
      pan_verified: true,
      aadhaar_verified: true,
    };
    expect((await checkVoicelinkKyc(s))?.status).toBe("completed");
  };
  /** A verified workspace with credits that picked this stock number; the pool has one free channel. */
  async function picked(did: { id: string }, credits = 100_000) {
    vl.state.profile = { channels: { available: 1, total: 5 } };
    const scope = await newScope();
    vl.state.kyc = { ...vl.state.kyc, is_complete: false };
    expect(await pickVoicelinkNumber(scope, did.id)).toMatchObject({
      emailed: true,
    });
    await verifyKyc(scope);
    if (credits) await topUp(scope, credits);
    return scope;
  }
  const bought = async (did = addStock()) => {
    const scope = await picked(did);
    expect(await buyVoicelinkNumber(scope, STOCK_PRICE)).toEqual({});
    const [row] = await numberRows(scope);
    return { scope, did, row: row! };
  };
  const purchases = () =>
    paths().filter((p) => /lock-did|add-channel|purchase\/confirm/.test(p));
  const later = (ms = 31 * 60_000) =>
    renewDueNumbers(new Date(Date.now() + ms));
  const DAYS4 = 4 * 86_400_000;

  test("listed first, marked in stock, priced from VoiceLink's rate or else the fixed price; with neither, not offered", async () => {
    const rated = addStock({ rate: 500, type: 2 });
    const unrated = addStock();
    const catalogue = addDid();
    const scope = await newScope();
    const list = await listed(scope);
    expect(list.slice(0, 2)).toEqual([
      expect.objectContaining({
        id: rated.id,
        paise: 50_000 + MARKUP,
        inStock: true,
      }),
      expect.objectContaining({
        id: unrated.id,
        paise: STOCK_PRICE,
        inStock: true,
      }),
    ]);
    expect(list.at(-1)).toMatchObject({ id: catalogue.id });
    // a known type is filtered; an unknown one shows everywhere; search applies to stock too
    expect((await listed(scope, "1")).map((n) => n.id)).toEqual([unrated.id]);
    expect(
      (await listed(scope, "2", rated.number.slice(-8))).map((n) => n.id),
    ).toEqual([rated.id]);
    vi.stubEnv("VOICELINK_STOCK_PRICE_PAISE", "unset"); // "" would fall back to the repo's .env
    const without = (await listed(scope)).map((n) => n.id);
    expect(without).toContain(rated.id);
    expect(without).not.toContain(unrated.id);
    expect(logs.join()).toContain("isn't offered");
    expect(logs.join()).not.toContain(unrated.number);
  });

  test("a number assigned by hand in the panel is never offered; an unreadable reply logs its shape only", async () => {
    const hand = addStock({ client: 77 });
    const scope = await newScope();
    expect((await listed(scope)).map((n) => n.id)).not.toContain(hand.id);
    vl.fetch.mockImplementationOnce(vl.fetch.getMockImplementation()!); // did-types
    vl.fetch.mockImplementationOnce(async () =>
      Response.json({ data: { secret: "+918012345678" } }),
    );
    await listed(scope);
    expect(logs.join()).toContain("reply shape: {data: {secret: string}}");
    expect(logs.join()).not.toContain("8012345678");
  });

  test("picking doesn't lock; buying after KYC buys nothing, charges once, assigns and routes", async () => {
    const did = addStock();
    const scope = await picked(did);
    expect((await account(scope)).pickedNumber).toBe(did.number);
    expect(await numberRows(scope)).toHaveLength(0);
    expect(await creditBalance(scope)).toBe(100_000);
    expect(await buyVoicelinkNumber(scope, STOCK_PRICE)).toEqual({});
    expect(purchases()).toEqual([]);
    expect(await creditBalance(scope)).toBe(100_000 - STOCK_PRICE);
    const clientId = Number((await account(scope)).authId);
    expect(vl.state.mapped).toEqual([
      {
        did_id: Number(did.id),
        client_id: clientId,
        call_recording: 0,
        user_status: 2,
      },
    ]);
    expect(vl.state.channels).toEqual([0, 1, 1]);
    expect(called("/call-routing/create")[0]!.body).toMatchObject({
      did_id: Number(did.id),
      status: 1,
    });
    expect((await numberRows(scope))[0]).toMatchObject({
      status: "active",
      voicelinkStock: true,
      monthlyPaise: STOCK_PRICE,
    });
    expect((await listed(scope)).map((n) => n.id)).not.toContain(did.id); // held now
  });

  test("with no free channel nothing is charged or assigned; a channel the client already holds will do", async () => {
    const did = addStock();
    const scope = await picked(did);
    vl.state.profile = { channels: { available: 0, total: 1 } };
    expect((await buyVoicelinkNumber(scope, STOCK_PRICE)).error).toContain(
      "no free VoiceLink call channel",
    );
    expect(await creditBalance(scope)).toBe(100_000);
    expect(await numberRows(scope)).toHaveLength(0);
    expect(vl.state.mapped).toHaveLength(0);
    Object.assign(vl.state.clients.at(-1)!, { channel_count: 1 });
    expect(await buyVoicelinkNumber(scope, STOCK_PRICE)).toEqual({});
  });

  test.each(["map-did", "1001"])(
    "a definite failure (%s) refunds and keeps it in stock",
    async (step) => {
      const did = addStock();
      const scope = await picked(did);
      vl.state.fail.set(
        step === "1001" ? (await account(scope)).authId : step,
        422,
      );
      expect((await buyVoicelinkNumber(scope, STOCK_PRICE)).error).toContain(
        "refunded",
      );
      expect(await creditBalance(scope)).toBe(100_000);
      expect(await numberRows(scope)).toHaveLength(0);
      expect((await listed(scope)).map((n) => n.id)).toContain(did.id);
    },
  );

  test("two workspaces can't both get it: one is charged, one assignment is made", async () => {
    const did = addStock();
    const a = await picked(did);
    const b = await picked(did);
    vl.state.profile = { channels: { available: 5, total: 5 } };
    const results = await Promise.all([
      buyVoicelinkNumber(a, STOCK_PRICE),
      buyVoicelinkNumber(b, STOCK_PRICE),
    ]);
    expect(results.filter((r) => !r.error)).toHaveLength(1);
    expect((await creditBalance(a)) + (await creditBalance(b))).toBe(
      200_000 - STOCK_PRICE,
    );
    expect(vl.state.mapped).toHaveLength(1);
    expect((await numberRows(a)).length + (await numberRows(b)).length).toBe(1);
  });

  test.each(["release", "non-payment"])(
    "%s keeps the number: relisted at its price, and the next buyer gets it by reassign",
    async (how) => {
      const first = await bought();
      const { did } = first;
      const oldClient = vl.state.stock.get(did.id)!.client!;
      if (how === "release") {
        expect(await releaseManagedNumber(first.scope, first.row.id)).toEqual(
          {},
        );
      } else {
        await addCredits({
          organizationId: first.scope.organizationId,
          paise: 1,
          kind: "topup",
          key: `t:${randomUUID()}`,
        });
        await withOrg(first.scope.organizationId, (tx) =>
          tx.update(phoneNumbers).set({
            paidThrough: new Date("2026-01-01"),
            monthlyPaise: 10_000_000,
          }),
        );
        await renewDueNumbers(new Date("2026-01-02"));
      }
      const price = how === "release" ? STOCK_PRICE : 10_000_000;
      expect(called("/reseller/did/release")).toHaveLength(0);
      expect(await numberRows(first.scope)).toHaveLength(0);
      expect(await routeNumber(did.number)).toBeUndefined(); // so the connect route refuses its calls
      expect(called("/call-routing/update/9").at(-1)!.body).toEqual({
        status: 0,
      });
      expect(vl.state.channels.at(-1)).toBe(0);

      vi.stubEnv("VOICELINK_STOCK_PRICE_PAISE", "99"); // the last sale price stays
      const next = await picked(did, price);
      expect((await listed(next)).find((n) => n.id === did.id)).toMatchObject({
        paise: price,
        inStock: true,
      });
      expect(JSON.stringify(await listed(next))).not.toContain(
        String(oldClient),
      );
      expect(await buyVoicelinkNumber(next, price)).toEqual({});
      const clientId = Number((await account(next)).authId);
      expect(called("/reseller/did/reassign").map((c) => c.body)).toEqual([
        { did_id: Number(did.id), client_id: clientId, call_recording: 0 },
      ]);
      expect(vl.state.mapped).toHaveLength(1); // only the first sale mapped it
      const bot = vl.state.bots.find((b) => b.client_id === clientId)!;
      expect(called("/call-routing/update/9").at(-1)!.body).toMatchObject({
        inbound_websocket_bot_id: bot.id,
        status: 1,
      });
      expect(purchases()).toEqual([]);
    },
  );

  test("a freed number moved to another client by hand is no longer offered", async () => {
    const { scope, did, row } = await bought();
    await releaseManagedNumber(scope, row.id);
    expect((await listed(scope)).map((n) => n.id)).toContain(did.id);
    vl.state.stock.get(did.id)!.client = 4242;
    expect((await listed(scope)).map((n) => n.id)).not.toContain(did.id);
  });

  test("the workspace that gave it back gets it again without assigning", async () => {
    const { scope, did, row } = await bought();
    await releaseManagedNumber(scope, row.id);
    expect(await pickVoicelinkNumber(scope, did.id)).toEqual({});
    expect(await buyVoicelinkNumber(scope, STOCK_PRICE)).toEqual({});
    expect(called("/reseller/did/reassign")).toHaveLength(0);
    expect(vl.state.mapped).toHaveLength(1);
  });

  const unclear = async (step = "map-did") => {
    const did = addStock();
    const scope = await picked(did);
    vl.state.fail.set(step, 0);
    expect((await buyVoicelinkNumber(scope, STOCK_PRICE)).error).toContain(
      "confirming",
    );
    vl.state.fail.delete(step);
    expect((await numberRows(scope))[0]!.status).toBe("pending");
    expect(await creditBalance(scope)).toBe(100_000 - STOCK_PRICE);
    return { scope, did, clientId: Number((await account(scope)).authId) };
  };

  test("unclear, and it's on the client after all: set up, not refunded", async () => {
    const { scope, did, clientId } = await unclear();
    vl.state.stock.get(did.id)!.client = clientId;
    await later();
    expect((await numberRows(scope))[0]!.status).toBe("active");
    expect(await creditBalance(scope)).toBe(100_000 - STOCK_PRICE);
    expect(vl.state.mapped).toHaveLength(0);
  });

  test("unclear, and it's still on no client: refunded", async () => {
    const { scope } = await unclear();
    await later();
    expect(await numberRows(scope)).toHaveLength(0);
    expect(await creditBalance(scope)).toBe(100_000);
  });

  test("unclear and VoiceLink can't say: never refunded, even after days", async () => {
    const { scope } = await unclear();
    vl.state.fail.set("available-dids", 500);
    await later(DAYS4);
    expect(await numberRows(scope)).toHaveLength(1);
    expect(await creditBalance(scope)).toBe(100_000 - STOCK_PRICE);
    expect(logs.join()).toContain("stays pending");
  });

  test("unclear and the lists name no client: the assignment is sent again, and only success settles it", async () => {
    const { scope, did, clientId } = await unclear();
    vl.state.namesClients = false;
    vl.state.stock.get(did.id)!.client = clientId; // it did go through
    vl.state.fail.set("reassign", 422);
    await later(DAYS4);
    expect((await numberRows(scope))[0]!.status).toBe("pending");
    expect(await creditBalance(scope)).toBe(100_000 - STOCK_PRICE);
    vl.state.fail.delete("reassign");
    await later(DAYS4);
    expect((await numberRows(scope))[0]!.status).toBe("active");
  });
});

describe("numbers assigned on VoiceLink by hand", () => {
  beforeEach(() => {
    vi.stubEnv("CALL_PRICE_PAISE_PER_MINUTE", "100");
    vi.stubEnv("CREDENTIALS_KEY", Buffer.alloc(32, 7).toString("base64"));
    vl.state.profile = { channels: { available: 5, total: 5 } };
  });
  /** A workspace with a verified VoiceLink client holding no channel, as ours do. */
  async function withClientRow(kyc = "completed") {
    const scope = await newScope();
    const clientId = String(5000 + ++seq);
    await withOrg(scope.organizationId, (tx) =>
      tx.insert(telephonyAccounts).values({
        organizationId: scope.organizationId,
        provider: "voicelink",
        authId: clientId,
        managed: true,
        kycStatus: kyc as never,
        connectedBy: scope.userId,
      }),
    );
    const row: (typeof vl.state.clients)[number] = {
      id: Number(clientId),
      email: "a@b.test",
      username: "ws",
      channel_count: 0,
    };
    vl.state.clients.push(row);
    return { scope, clientId, row };
  }
  const assign = (client?: string) => {
    const id = String(7000 + ++seq);
    const number = `+9170${String(30_000_000 + seq)}`;
    vl.state.stock.set(id, {
      number,
      ...(client && { client: Number(client) }),
    });
    return { id, number };
  };
  const sync = (s: OrgScope) => syncVoicelinkNumbers(s);
  const FORBIDDEN = [
    "/reseller/did/release",
    "/reseller/client/map-did",
    "/reseller/did/reassign",
  ];
  const untouched = () =>
    expect(paths().filter((p) => FORBIDDEN.includes(p))).toEqual([]);
  async function onlineAgent(scope: OrgScope) {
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
    return agentId;
  }

  test("one and several are imported, given channels and routed; no rent, no map or release", async () => {
    const { scope, clientId, row } = await withClientRow();
    const one = assign(clientId);
    assign(); // on no client
    assign("424242"); // someone else's
    expect(await sync(scope)).toEqual({});
    expect(await numberRows(scope)).toEqual([
      expect.objectContaining({
        number: one.number,
        provider: "voicelink",
        voicelinkDidId: one.id,
        managed: false,
        voicelinkStock: false,
        status: "active",
        monthlyPaise: null,
        paidThrough: null,
      }),
    ]);
    expect(vl.state.channels).toEqual([1]);
    // as the real reply has it: channels.allocated, no channel_count
    delete row.channel_count;
    row.channels = { allocated: 1 };
    const two = assign(clientId);
    expect(await sync(scope)).toEqual({});
    expect((await numberRows(scope)).map((n) => n.number).sort()).toEqual(
      [one.number, two.number].sort(),
    );
    expect(vl.state.channels).toEqual([1, 2]);
    expect(called("/call-routing/create")).toHaveLength(2);
    expect(await creditBalance(scope)).toBe(0);
    untouched();
    const before = await numberRows(scope);
    // the job also works on other tests' numbers, so only this workspace's are looked at
    await renewDueNumbers(new Date(Date.now() + 90 * 86_400_000));
    expect(await numberRows(scope)).toEqual(before);
    for (const d of [one, two])
      expect(vl.state.released).not.toContain(d.number.slice(1));
    expect(logs.join()).toContain("VoiceLink reports 2");
    expect(logs.join()).not.toContain(one.number.slice(3));
  });

  test("assignable to an agent, answers and places calls; release and remove are refused", async () => {
    const { scope, clientId } = await withClientRow();
    const did = assign(clientId);
    await sync(scope);
    await topUp(scope, 100_000);
    const [n] = await numberRows(scope);
    const agentId = await onlineAgent(scope);
    expect(await assignPhoneNumber(scope, agentId, n!.id)).toEqual({});
    expect((await agentPhoneNumbers(scope, agentId)).assigned).toMatchObject({
      id: n!.id,
    });
    const response = await connect(
      new Request("http://x/api/runtime/telephony/voicelink/connect", {
        method: "POST",
        body: JSON.stringify({
          workspace: workspaceTicket(scope.organizationId),
          to: did.number.slice(1),
          from: "9848012345",
          callSid: randomUUID(),
        }),
      }),
    );
    expect(response.status).toBe(200);
    expect(
      await placeCall(scope, agentId, { to: "+919848012346", consent: true }),
    ).toMatchObject({ callId: expect.any(String) });
    expect((await releaseManagedNumber(scope, n!.id)).error).toBeTruthy();
    expect((await retryNumberSetup(scope, n!.id)).error).toBeTruthy();
    expect((await removePhoneNumber(scope, n!.id)).error).toBeTruthy();
    expect(await numberRows(scope)).toHaveLength(1);
    untouched();
  });

  test("the client list's assigned DIDs attribute a number when the purchased list names no client", async () => {
    const { scope, row } = await withClientRow();
    vl.state.namesClients = false;
    const mine = assign();
    const other = assign();
    row.assigned_dids = [{ did_number: mine.number.slice(3) }];
    await sync(scope);
    expect((await numberRows(scope)).map((n) => n.number)).toEqual([
      mine.number,
    ]);
    expect(logs.join()).not.toContain(other.number.slice(3));
    row.assigned_dids = [];
    await sync(scope);
    expect(await numberRows(scope)).toHaveLength(0);
  });

  test("neither reply naming the client: nothing imported, only shapes logged", async () => {
    const { scope, clientId, row } = await withClientRow();
    vl.state.namesClients = false;
    const did = assign(clientId);
    row.assigned_dids = "a string we can't read";
    expect((await sync(scope)).error).toBeTruthy();
    expect(await numberRows(scope)).toHaveLength(0);
    expect(logs.join()).toContain("did_number: string");
    expect(logs.join()).not.toContain(did.number.slice(3));
  });

  test("another workspace's number is never imported", async () => {
    const a = await withClientRow();
    const b = await withClientRow();
    const did = assign(a.clientId);
    await sync(a.scope);
    vl.state.stock.get(did.id)!.client = Number(b.clientId);
    await sync(b.scope);
    expect(await numberRows(b.scope)).toHaveLength(0);
    expect(await numberRows(a.scope)).toHaveLength(1);
    expect(logs.join()).toContain("another workspace");
  });

  test.each(["clients", "purchased"])(
    "an unreadable %s list changes nothing",
    async (step) => {
      const { scope, clientId } = await withClientRow();
      const did = assign(clientId);
      await sync(scope);
      vl.state.stock.delete(did.id);
      assign(clientId);
      vl.state.fail.set(step, 500);
      expect((await sync(scope)).error).toBeTruthy();
      expect((await numberRows(scope)).map((n) => n.number)).toEqual([
        did.number,
      ]);
    },
  );

  test("unassigned on VoiceLink: it leaves the workspace and its agent, its channel returns; bought ones stay", async () => {
    const { scope, clientId, row } = await withClientRow();
    const did = assign(clientId);
    await sync(scope);
    row.channel_count = 1;
    const [n] = await numberRows(scope);
    await assignPhoneNumber(scope, await onlineAgent(scope), n!.id);
    await withOrg(scope.organizationId, (tx) =>
      tx.insert(phoneNumbers).values({
        organizationId: scope.organizationId,
        accountId: n!.accountId,
        number: "+917111111111",
        provider: "voicelink",
        voicelinkDidId: "1",
        managed: true,
        status: "active",
        monthlyPaise: 100,
        paidThrough: new Date(Date.now() + 86_400_000),
      }),
    );
    row.channel_count = 2;
    vl.state.stock.get(did.id)!.client = undefined;
    await sync(scope);
    expect((await numberRows(scope)).map((x) => x.number)).toEqual([
      "+917111111111",
    ]);
    expect(vl.state.channels.at(-1)).toBe(1);
    untouched();
  });

  test("no free channel: shown as waiting, no calls, recovers on retry; never bought", async () => {
    const { scope, clientId } = await withClientRow();
    assign(clientId);
    vl.state.profile = { channels: { available: 0, total: 1 } };
    await sync(scope);
    expect((await numberRows(scope))[0]!.status).toBe("pending");
    expect(vl.state.channels).toEqual([]);
    expect(called("/call-routing/create")).toHaveLength(0);
    vl.state.profile = { channels: { available: 1, total: 2 } };
    await sync(scope);
    expect((await numberRows(scope))[0]!.status).toBe("active");
    expect(paths().filter((p) => p.includes("purchase/add"))).toEqual([]);
  });

  test("a routing failure shows needs setup and the next sync retries it", async () => {
    const { scope, clientId, row } = await withClientRow();
    assign(clientId);
    vl.state.fail.set("create", 500);
    await sync(scope);
    expect((await numberRows(scope))[0]!.status).toBe("setup_failed");
    row.channel_count = 1;
    vl.state.fail.clear();
    await sync(scope);
    expect((await numberRows(scope))[0]!.status).toBe("active");
    expect(vl.state.channels).toEqual([1]);
  });

  test("a freed stock number: left as stock on its old client, imported and forgotten when moved by hand", async () => {
    const { scope, clientId } = await withClientRow();
    const left = assign(clientId);
    const moved = assign(clientId);
    const freed = (d: { id: string; number: string }, from: string) => ({
      didId: d.id,
      number: d.number,
      clientId: from,
      monthlyPaise: 100,
    });
    await db
      .insert(voicelinkFreedDids)
      .values([freed(left, clientId), freed(moved, "31337")]);
    await sync(scope);
    expect((await numberRows(scope)).map((n) => n.number)).toEqual([
      moved.number,
    ]);
    const remembered = async () =>
      (await db.select().from(voicelinkFreedDids))
        .map((f) => f.didId)
        .filter((id) => [left.id, moved.id].includes(id));
    expect(await remembered()).toEqual([left.id]);
    // taken off the old client by hand: no longer a leftover, so assigning it again counts
    vl.state.stock.get(left.id)!.client = undefined;
    await sync(scope);
    expect(await remembered()).toEqual([]);
    vl.state.stock.get(left.id)!.client = Number(clientId);
    await sync(scope);
    expect(await numberRows(scope)).toHaveLength(2);
  });

  test("only owners and admins; a workspace without a client asks VoiceLink nothing", async () => {
    const { scope } = await withClientRow();
    expect((await sync({ ...scope, role: "member" })).error).toBeTruthy();
    expect(await sync(await newScope())).toEqual({});
    expect(paths()).toEqual([]);
  });
});

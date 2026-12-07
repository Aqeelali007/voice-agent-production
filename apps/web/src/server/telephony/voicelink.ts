import { randomBytes } from "node:crypto";

import { z } from "zod";

import {
  voicelinkClientCps,
  voicelinkMarkupPaise,
  voicelinkReseller,
} from "@/env";
import { shapeOf } from "@/server/telephony/vobiz-partner";
import { toE164 } from "@/server/telephony/vobiz";

// Our VoiceLink reseller account's API (https://app.voicelink.co.in/documentation/): inventory, buying a number, the
// workspace's client, and its KYC. Credentials come only from the environment and travel only in the login body and
// the Bearer header. KYC data passes straight through (browser -> us -> VoiceLink): nothing here stores it, and
// failed calls log their HTTP status and, for reads, the reply's shape only (shapeOf), never a value or a body.

const MAX_REPLY = 1024 * 1024;
const TIMEOUT_MS = 20_000;
const TOKEN_MS = 6 * 3_600_000; // the docs give no lifetime: re-login after this, or at once on a 401
const enc = encodeURIComponent;

export type Reply = { ok: boolean; status: number; json: unknown };

let cached: { token: string; at: number } | undefined;

/** Drops the cached API token (the next call logs in again). */
export const forgetVoicelinkToken = () => {
  cached = undefined;
  profileCache = undefined;
  placeCache.clear();
};

/** The reply body as JSON, cut off past MAX_REPLY; undefined when it isn't JSON. */
async function readJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const read = await reader?.read().catch(() => undefined);
    if (!read || read.done) break;
    size += read.value.byteLength;
    if (size > MAX_REPLY) {
      await reader?.cancel();
      return undefined;
    }
    chunks.push(read.value);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return undefined;
  }
}

async function send(
  url: string,
  init: RequestInit,
): Promise<Reply | undefined> {
  const response = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }).catch(() => undefined);
  return response
    ? {
        ok: response.ok,
        status: response.status,
        json: await readJson(response),
      }
    : undefined;
}

const Login = z.object({
  data: z.object({ access_token: z.string().min(8).max(2048) }),
});

async function token(fresh = false) {
  const reseller = voicelinkReseller();
  if (!reseller) return undefined;
  if (!fresh && cached && Date.now() - cached.at < TOKEN_MS)
    return cached.token;
  const r = await send(`${reseller.apiUrl}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      username: reseller.username,
      password: reseller.password,
    }),
  });
  const parsed = r?.ok ? Login.safeParse(r.json) : undefined;
  if (!parsed?.success) {
    console.warn(`VoiceLink login failed (HTTP ${r?.status ?? "no answer"}).`);
    cached = undefined;
    return undefined;
  }
  cached = { token: parsed.data.data.access_token, at: Date.now() };
  return cached.token;
}

type Options = {
  query?: Record<string, string>;
  json?: Record<string, unknown>;
  form?: FormData;
};

/** One request as the reseller: re-logs in once on a 401. undefined when VoiceLink couldn't be reached or logged into. */
async function call(
  method: "GET" | "POST",
  path: string,
  { query, json, form }: Options = {},
  retried = false,
): Promise<Reply | undefined> {
  const reseller = voicelinkReseller();
  const bearer = await token(retried);
  if (!reseller || !bearer) return undefined;
  const qs = query ? `?${new URLSearchParams(query)}` : "";
  const r = await send(`${reseller.apiUrl}${path}${qs}`, {
    method,
    headers: {
      Authorization: `Bearer ${bearer}`,
      Accept: "application/json",
      ...(json ? { "Content-Type": "application/json" } : {}),
    },
    body: form ?? (json ? JSON.stringify(json) : undefined),
  });
  if (r?.status === 401 && !retried)
    return call(method, path, { query, json, form }, true);
  return r;
}

/** The `data` of VoiceLink's {data, status, message} wrapper. */
const dataOf = (r: Reply | undefined): unknown =>
  r?.json && typeof r.json === "object"
    ? (r.json as { data?: unknown }).data
    : undefined;

/** VoiceLink's own short `message` for a refusal, to show the person who made the request; never logged. */
function said(r: Reply | undefined) {
  const m = (r?.json as { message?: unknown } | undefined)?.message;
  return typeof m === "string" && m ? m.slice(0, 200) : undefined;
}

const warn = (step: string, r: Reply | undefined) =>
  console.warn(`VoiceLink ${step} failed (HTTP ${r?.status ?? "no answer"}).`);

// ---- The reseller's channels, and states and cities -----------------------------------------------------------

const PROFILE_MS = 5 * 60_000;
let profileCache: { at: number; value: Profile } | undefined;
export type Profile = {
  available: number; // channels still free to give a client; meaningless when unlimited
  unlimited: boolean;
};

const ProfileReply = z.looseObject({
  channels: z.looseObject({ available: z.coerce.number().optional() }),
});

/**
 * Our reseller's channel pool (`channels.available`: the channels that can still be given to a client). Every
 * channel figure is -1 on an unlimited-channel account. Cached a few minutes unless `fresh`; undefined when unreadable.
 */
export async function getProfile(fresh = false): Promise<Profile | undefined> {
  if (!fresh && profileCache && Date.now() - profileCache.at < PROFILE_MS)
    return profileCache.value;
  const r = await call("GET", "/reseller/profile");
  const parsed = r?.ok ? ProfileReply.safeParse(dataOf(r)) : undefined;
  if (!parsed?.success) return (warn("profile read", r), undefined);
  const channels = Object.values(parsed.data.channels);
  const unlimited = channels.some((v) => v === -1);
  const value = {
    available: unlimited ? 0 : Math.max(0, parsed.data.channels.available ?? 0),
    unlimited,
  };
  profileCache = { at: Date.now(), value };
  return value;
}

export type Place = { id: string; name: string };
const PLACE_MS = 5 * 60_000;
const placeCache = new Map<string, { at: number; value: Place[] }>();

async function places(path: string, query: Record<string, string>) {
  const key = `${path}?${new URLSearchParams(query)}`;
  const hit = placeCache.get(key);
  if (hit && Date.now() - hit.at < PLACE_MS) return hit.value;
  const r = await call("GET", path, { query });
  const data = dataOf(r);
  const list = Array.isArray(data)
    ? data
    : data && typeof data === "object"
      ? (data as { data?: unknown }).data
      : undefined;
  if (!r?.ok || !Array.isArray(list)) return (warn("place list", r), undefined);
  const Row = z.looseObject({
    id: z.coerce.string().min(1).max(20),
    name: z.string().min(1).max(100).optional(),
    state_name: z.string().min(1).max(100).optional(),
    city_name: z.string().min(1).max(100).optional(),
  });
  const value = list.flatMap((row): Place[] => {
    const p = Row.safeParse(row);
    const name = p.success
      ? (p.data.name ?? p.data.state_name ?? p.data.city_name)
      : undefined;
    return p.success && name ? [{ id: p.data.id, name }] : [];
  });
  placeCache.set(key, { at: Date.now(), value });
  return value;
}

/** The active states, as id and name (the name is what KYC takes). */
export const stateList = (search = "") =>
  places("/state/list", search ? { search } : {});

/** The active cities of a state. */
export const cityList = (stateId: string) =>
  places("/city/list", { state_id: stateId });

// ---- Inventory ----------------------------------------------------------------------------------------------

export type DidType = { id: string; name: string };

const TypesReply = z.array(
  z.looseObject({
    id: z.coerce.string(),
    name: z.string().max(60),
    requires_request: z.union([z.boolean(), z.number(), z.string()]).optional(),
  }),
);

/** The number types a reseller can buy outright (types that need a request are left out). */
export async function didTypes(): Promise<DidType[] | undefined> {
  const r = await call("GET", "/reseller/did-types");
  const parsed = r?.ok ? TypesReply.safeParse(dataOf(r)) : undefined;
  if (!parsed?.success) return (warn("number types read", r), undefined);
  return parsed.data
    .filter((t) => ![true, 1, "1"].includes(t.requires_request as never))
    .map((t) => ({ id: t.id, name: t.name }));
}

export type Did = {
  id: string;
  number: string; // E.164
  typeLabel: string;
  paise: number; // our monthly price: VoiceLink's rate x 100 + our markup
  inStock?: true; // already on our reseller account: given to the client, never bought
};

const Item = z.looseObject({
  id: z.coerce.string(),
  did_number: z.coerce.string(),
  type_label: z.string().max(60).optional().catch(undefined),
  country_code: z.coerce.string().optional().catch(undefined),
  // a positive number (or its text): null, "" and 0 are never "free", they make the item unsellable
  monthly_rate: z
    .union([z.number(), z.string().trim().min(1)])
    .transform(Number)
    .pipe(z.number().positive().finite()),
});

/** The number in E.164: VoiceLink may list it with or without the country code. */
function e164Of(didNumber: string, countryCode = "+91") {
  const digits = didNumber.replace(/\D/g, "");
  const cc = countryCode.replace(/\D/g, "") || "91";
  return toE164(digits.length <= 10 ? `${cc}${digits}` : digits);
}

// toFixed first, so 1.005 x 100 can't round the wrong way
const paiseOf = (monthlyRate: number) =>
  Math.round(Number((monthlyRate * 100).toFixed(2))) + voicelinkMarkupPaise();

function didOf(raw: unknown): Did | undefined {
  const item = Item.safeParse(raw);
  const number =
    item.success && e164Of(item.data.did_number, item.data.country_code);
  if (!item.success || !number)
    console.warn(`VoiceLink inventory item skipped. Shape: ${shapeOf(raw)}`);
  return item.success && number
    ? {
        id: item.data.id,
        number,
        typeLabel: item.data.type_label ?? "",
        paise: paiseOf(item.data.monthly_rate),
      }
    : undefined;
}

/**
 * One page of VoiceLink's purchasable numbers (whole inventory), of a type (1 toll-free, 2 mobile, 3 landline) and
 * whose digits contain `search`. `more` when another page may follow. The page's wrapper isn't documented, so a
 * Laravel paginator (data.data, last_page) and a plain list are both read.
 */
export async function inventory(q: {
  type: string;
  search?: string;
  page?: number;
  perPage?: number;
}) {
  const perPage = q.perPage ?? 25;
  const page = q.page ?? 1;
  const r = await call("GET", "/reseller/purchase/dids", {
    query: {
      country_code: "+91",
      type: q.type,
      months: "1",
      number: q.search ?? "",
      per_page: String(perPage),
      page: String(page),
    },
  });
  const data = dataOf(r);
  const list = Array.isArray(data)
    ? data
    : data &&
        typeof data === "object" &&
        Array.isArray((data as { data?: unknown }).data)
      ? (data as { data: unknown[] }).data
      : undefined;
  if (!r?.ok || !list) {
    warn("inventory read", r);
    if (r?.ok)
      console.warn(`VoiceLink inventory reply shape: ${shapeOf(r.json)}`);
    return undefined;
  }
  const meta = (data && !Array.isArray(data) ? data : {}) as {
    last_page?: unknown;
    next_page_url?: unknown;
  };
  const more =
    typeof meta.last_page === "number"
      ? page < meta.last_page
      : meta.next_page_url !== undefined
        ? Boolean(meta.next_page_url)
        : list.length >= perPage;
  return {
    numbers: list.flatMap((item) => {
      const did = didOf(item);
      return did ? [did] : [];
    }),
    more,
  };
}

// ---- Buying -------------------------------------------------------------------------------------------------

const Lock = z.object({
  order_id: z.coerce.string().min(1).max(64),
  locked_dids: z.array(z.unknown()).optional().catch(undefined),
});

/**
 * Locks one number for a short time: its order and, as VoiceLink prices it now, the number. "taken" on a definite
 * refusal (4xx); undefined when VoiceLink didn't answer.
 */
export async function lockDid(didId: string, orderId?: string) {
  const r = await call("POST", "/reseller/purchase/lock-did", {
    json: {
      did_ids: [Number(didId)],
      months: 1,
      ...(orderId ? { order_id: orderId } : {}),
    },
  });
  const parsed = r?.ok ? Lock.safeParse(dataOf(r)) : undefined;
  if (parsed?.success) {
    const did = didOf({
      id: didId,
      ...(parsed.data.locked_dids?.[0] as object),
    });
    return { orderId: parsed.data.order_id, did };
  }
  warn("lock", r);
  return r && r.status >= 400 && r.status < 500
    ? ("taken" as const)
    : undefined;
}

/**
 * Buys one locked number: lock, add one channel, confirm. `definite` is true when nothing was bought (so the caller
 * may refund); false when the confirm didn't answer clearly and the number may be bought (settled later).
 */
export async function purchaseDid(didId: string, addChannel = true) {
  const lock = await lockDid(didId);
  if (!lock || lock === "taken")
    return { ok: false as const, definite: true, taken: lock === "taken" };
  // A free channel in our pool (or an unlimited account) is used as it is: none is added to the order.
  const channel = addChannel
    ? await call("POST", "/reseller/purchase/add-channel", {
        json: { channel_count: 1, months: 1, order_id: lock.orderId },
      })
    : undefined;
  if (addChannel && !channel?.ok)
    return (
      warn("add channel", channel),
      { ok: false as const, definite: true, taken: false }
    );
  const confirm = await call("POST", "/reseller/purchase/confirm", {
    json: { order_id: lock.orderId },
  });
  if (confirm?.ok) return { ok: true as const, orderId: lock.orderId };
  warn("confirm", confirm);
  const why = reasonsIn(confirm?.json);
  console.warn(
    `VoiceLink confirm refused: ${refusalOf({ ...(why.message ? { message: why.message } : {}), ...why.errors }, undefined)}. Channel added to this order: ${addChannel}.`,
  );
  const definite =
    confirm !== undefined &&
    confirm.status >= 400 &&
    confirm.status < 500 &&
    confirm.status !== 408 &&
    confirm.status !== 429;
  return { ok: false as const, definite, taken: false };
}

const Purchased = z.looseObject({
  id: z.coerce.string(),
  did_number: z.coerce.string(),
  country_code: z.coerce.string().optional().catch(undefined),
});

const LIST_PAGES = 50; // 100 a page: more than 5,000 rows can't be proven absent, so "can't say"

/**
 * Every row of a reseller list (a plain array or a paginated {data}), or the rows up to the first page holding one
 * `until` accepts. undefined when VoiceLink can't say (an error, a reply we can't read, or a list past our bound).
 */
async function listAll(
  path: string,
  step: string,
  until?: (row: unknown) => boolean,
) {
  const rows: unknown[] = [];
  for (let page = 1; page <= LIST_PAGES; page++) {
    const r = await call("GET", path, {
      query: { per_page: "100", page: String(page) },
    });
    const data = dataOf(r) ?? r?.json;
    const list = Array.isArray(data)
      ? data
      : data &&
          typeof data === "object" &&
          Array.isArray((data as { data?: unknown }).data)
        ? (data as { data: unknown[] }).data
        : undefined;
    if (!r?.ok || !list) {
      warn(step, r);
      if (r?.ok)
        console.warn(`VoiceLink ${step} reply shape: ${shapeOf(r.json)}`);
      return undefined;
    }
    rows.push(...list);
    if (until && list.some(until)) return rows;
    const meta = (data && !Array.isArray(data) ? data : {}) as {
      last_page?: unknown;
      next_page_url?: unknown;
    };
    const more =
      typeof meta.last_page === "number"
        ? page < meta.last_page
        : meta.next_page_url !== undefined
          ? Boolean(meta.next_page_url)
          : list.length >= 100;
    if (!more) return rows;
  }
  return undefined;
}

/**
 * The DID (VoiceLink's id) of a number the reseller owns; null only once the whole purchased list was read and the
 * number isn't in it (the `number` filter isn't documented, so it isn't relied on); undefined when VoiceLink can't
 * say.
 */
export async function purchasedDidId(e164: string) {
  const idIfMatch = (raw: unknown) => {
    const p = Purchased.safeParse(raw);
    return p.success && e164Of(p.data.did_number, p.data.country_code) === e164
      ? p.data.id
      : undefined;
  };
  const rows = await listAll(
    "/reseller/did/purchased",
    "purchased list read",
    (raw) => idIfMatch(raw) !== undefined,
  );
  return rows && (rows.map(idIfMatch).find((id) => id !== undefined) ?? null);
}

// ---- Our own stock (numbers already on the reseller account) ---------------------------------------------------

// Neither list's fields are documented beyond the DID's id and number: everything else is read only if it's there.
const shortId = z.coerce.string().min(1).max(40).optional().catch(undefined);
const StockItem = z.looseObject({
  id: z.coerce.string().regex(/^\d{1,12}$/),
  did_number: z.coerce.string(),
  country_code: z.coerce.string().optional().catch(undefined),
  did_type: z
    .union([z.number(), z.string().max(60)])
    .optional()
    .catch(undefined),
  type_label: z.string().max(60).optional().catch(undefined),
  monthly_rate: z
    .union([z.number(), z.string().trim().min(1)])
    .transform(Number)
    .pipe(z.number().positive().finite())
    .optional()
    .catch(undefined),
  client_id: shortId,
  client: z.looseObject({ id: shortId }).optional().catch(undefined),
});

export type ResellerDid = {
  id: string;
  number: string; // E.164
  typeId?: string;
  typeLabel: string;
  paise?: number; // our price from VoiceLink's rate, when it carries a positive one
  clientId?: string; // the client it's mapped to, when the reply says
};

function resellerDid(raw: unknown, step: string): ResellerDid | undefined {
  const p = StockItem.safeParse(raw);
  const number = p.success && e164Of(p.data.did_number, p.data.country_code);
  if (!p.success || !number) {
    console.warn(`VoiceLink ${step} item skipped. Shape: ${shapeOf(raw)}`);
    return undefined;
  }
  const d = p.data;
  // `null` coerces to "null" and an unassigned DID may read 0: neither names a client.
  const clientId = [d.client_id, d.client?.id].find(
    (c) => c && !["0", "null"].includes(c),
  );
  return {
    id: d.id,
    number,
    typeId: d.did_type === undefined ? undefined : String(d.did_type),
    typeLabel: d.type_label ?? "",
    paise: d.monthly_rate === undefined ? undefined : paiseOf(d.monthly_rate),
    clientId,
  };
}

async function resellerDids(path: string, step: string) {
  const rows = await listAll(path, step);
  return rows?.flatMap((raw) => resellerDid(raw, step) ?? []);
}

/** The reseller's numbers not assigned to any client; undefined when VoiceLink can't say. */
export const availableDids = () =>
  resellerDids("/reseller/client/available-dids", "available numbers read");

/** Every number the reseller owns; undefined when VoiceLink can't say. */
export const ownedDids = () =>
  resellerDids("/reseller/did/purchased", "purchased list read");

/** Gives the number back to VoiceLink. True when released, or when VoiceLink says it isn't ours to release. */
export async function releaseDid(e164: string) {
  const r = await call("POST", "/reseller/did/release", {
    // release_mode 1: the spec lists 1|2 without saying what they mean; 1 is the first, and the plain release.
    json: { did_number: e164.replace(/\D/g, ""), release_mode: 1 },
  });
  if (!r?.ok) return (warn("release", r), false);
  const d = (dataOf(r) ?? r.json) as {
    released_did_numbers?: unknown;
    invalid_did_numbers?: unknown;
  };
  const has = (v: unknown) => Array.isArray(v) && v.length > 0;
  // A 200 that names neither list is a plain success; one that names only invalid numbers means it isn't ours.
  return (
    has(d?.released_did_numbers) ||
    has(d?.invalid_did_numbers) ||
    (d?.released_did_numbers === undefined &&
      d?.invalid_did_numbers === undefined)
  );
}

// ---- Client -------------------------------------------------------------------------------------------------

export type NewClient = {
  firstName: string;
  lastName: string;
  username: string;
  email: string;
  plan: {
    planType: string;
    pulseSeconds: number;
    inboundRate: number;
    outboundRate: number;
    negativeThreshold: number;
  };
};

/** A strong random password, sent to VoiceLink only (it emails the person their credentials): never stored. */
export const randomPassword = () =>
  `${randomBytes(18).toString("base64url")}!9a`;

const Created = z.object({ client_id: z.coerce.string().min(1).max(64) });

/** A 422's field names and VoiceLink's reasons for the log, with emails and digit runs blanked (no personal data). */
export const refusalOf = (
  errors: Record<string, unknown>,
  freeChannels: number | undefined,
) =>
  Object.entries(errors)
    .slice(0, 12)
    .map(
      ([field, why]) =>
        `${field}: ${(Array.isArray(why) ? why : [why])
          .map((m) =>
            String(m)
              .replace(/\S+@\S+/g, "<email>")
              .replace(/\d{4,}/g, "<n>")
              .slice(0, 160),
          )
          .join(" / ")}`,
    )
    .join("; ") + ` (free channels in pool: ${freeChannels ?? "unknown"})`;

/** Opens the workspace's client under our reseller account. "email_taken" when VoiceLink says the email is a user already. */
export async function createClient(c: NewClient) {
  const limited = c.plan.planType === "limited";
  const profile = await getProfile();
  const r = await call("POST", "/reseller/client/create", {
    json: {
      first_name: c.firstName,
      last_name: c.lastName,
      username: c.username,
      email: c.email,
      password: randomPassword(),
      is_active: 1,
      // an unlimited-channel reseller gives clients connections per second, not channels
      ...(profile?.unlimited
        ? { allocated_cps: voicelinkClientCps() }
        : { channel_count: 1 }),
      plan_type: c.plan.planType,
      negative_threshold: c.plan.negativeThreshold,
      wallet_bypass: 1,
      ...(limited
        ? {
            pulse_seconds: [15, 20, 30, 45, 60].includes(c.plan.pulseSeconds)
              ? c.plan.pulseSeconds
              : 60,
            inbound_rate: c.plan.inboundRate,
            outbound_rate: c.plan.outboundRate,
          }
        : {}),
    },
  });
  const parsed = r?.ok ? Created.safeParse(dataOf(r)) : undefined;
  if (parsed?.success) {
    const { client_id: clientId } = parsed.data;
    // VoiceLink insists on a channel at creation; it goes straight back to our pool until the client has a number
    // (so an abandoned KYC holds none, and the first purchase doesn't buy a second one). Best effort.
    if (!profile?.unlimited) await setClientChannels(clientId, 0, c);
    return { clientId };
  }
  warn("client create", r);
  const { message, errors } = reasonsIn(r?.json);
  console.warn(
    `VoiceLink client create refused: ${refusalOf(
      { ...(message ? { message } : {}), ...errors },
      profile?.available,
    )}. Reply shape: ${shapeOf(r?.json)}`,
  );
  if (r?.status === 422 && "email" in errors) return "email_taken" as const;
  if (r?.status === 422 && /available channels/i.test(String(message)))
    return "no_channels" as const;
  return undefined;
}

/** The channels a client holds, as the client list says; undefined when it doesn't. */
export async function clientChannels(clientId: string) {
  const mine = (raw: unknown) => {
    const c = record(raw);
    return idOf(c?.client_id ?? c?.id) === clientId;
  };
  const rows = await listAll("/reseller/clients", "client list read", mine);
  return channelsOf(record(rows?.find(mine)));
}

/** A client row's channel count: `channels.allocated` (as the real reply has it), else `channel_count`. */
function channelsOf(client: Record<string, unknown> | undefined) {
  const value = record(client?.channels)?.allocated ?? client?.channel_count;
  const count =
    (typeof value === "number" || typeof value === "string") && value !== ""
      ? Number(value)
      : NaN;
  return Number.isSafeInteger(count) ? count : undefined;
}

const record = (v: unknown) =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;

// GET /reseller/clients is documented to carry each client's "assigned DID list", but not under which name.
const DID_LIST_KEYS = [
  "assigned_dids",
  "assigned_did_list",
  "assigned_did",
  "did_list",
  "dids",
  "did_numbers",
];

/** The numbers in a client row's assigned-DID list; undefined unless the list is there and every item is a number. */
function listedDids(client: Record<string, unknown>) {
  const list = DID_LIST_KEYS.map((k) => client[k]).find(Array.isArray);
  const numbers = list?.map((item: unknown) => {
    const row = record(item);
    const text = String((row ? (row.did_number ?? row.number) : item) ?? "");
    // ten digits at least, so a bare DID id is never read as a number
    return /^\+?[\d\s-]+$/.test(text) && text.replace(/\D/g, "").length >= 10
      ? e164Of(text, idOf(row?.country_code))
      : undefined;
  });
  return numbers?.every((n) => n !== undefined) ? numbers : undefined;
}

/**
 * The numbers VoiceLink says are on this client. A number counts only when a reply ties it to this exact client id:
 * the client's own assigned-DID list in GET /reseller/clients, or a client id on its row in the purchased list
 * (which also gives every DID's id). `unproven` are numbers whose absence can't be concluded. undefined when either
 * list can't be read completely, or neither names clients in a way we can read (their shapes are logged).
 */
export async function clientNumbers(clientId: string) {
  const mine = (raw: unknown) => {
    const c = record(raw);
    return idOf(c?.client_id ?? c?.id) === clientId;
  };
  const clients = await listAll("/reseller/clients", "client list read", mine);
  if (!clients) return undefined;
  const client = record(clients.find(mine));
  if (!client) {
    console.warn(
      `VoiceLink client list doesn't show the client. Row shape: ${shapeOf(clients[0])}`,
    );
    return undefined;
  }
  const step = "purchased list read";
  const purchased = await listAll("/reseller/did/purchased", step);
  if (!purchased) return undefined;
  const rows = purchased.flatMap((raw) => {
    const did = resellerDid(raw, step);
    if (!did) return [];
    const r = record(raw)!;
    // a client id, or an explicit "on nobody"
    const named =
      did.clientId !== undefined ||
      [null, 0, "0", ""].includes(r.client_id as never) ||
      r.client === null;
    return [{ ...did, named }];
  });
  if (rows.length < purchased.length) return undefined;
  const listed = listedDids(client);
  if (!listed && rows.length && !rows.some((r) => r.named)) {
    console.warn(
      `VoiceLink numbers not read: neither reply names the client readably. Client row shape: ${shapeOf(client)}. Purchased row shape: ${shapeOf(purchased[0])}`,
    );
    return undefined;
  }
  const assigned = new Map<string, string | undefined>(
    listed?.map((n) => [n, undefined]), // number -> DID id, from the purchased list below
  );
  const unproven = new Set<string>();
  for (const r of rows) {
    if (r.clientId !== clientId && !assigned.has(r.number)) {
      if (!listed && !r.named) unproven.add(r.number);
    } else if (r.clientId && r.clientId !== clientId) {
      assigned.delete(r.number); // the two replies disagree: neither imported nor removed
      unproven.add(r.number);
    } else assigned.set(r.number, r.id);
  }
  const channels = channelsOf(client);
  if (channels === undefined)
    console.warn(
      `VoiceLink channel count not found. Client row shape: ${shapeOf(client)}`,
    );
  return {
    assigned,
    unproven,
    channels,
  };
}

/** A refusal's message and field errors, wherever VoiceLink put them: `errors`, `data.errors`, or `data` itself. */
export function reasonsIn(json: unknown) {
  const body = record(json);
  const data = record(body?.data);
  const errors =
    record(body?.errors) ??
    record(data?.errors) ??
    // `data` counts only when it reads as an error list, so an echoed request is never logged
    (data && Object.values(data).every(Array.isArray) ? data : undefined) ??
    (typeof body?.data === "string" && body.data ? { data: body.data } : {});
  return { message: body?.message, errors };
}

/**
 * A client we opened earlier for this workspace (its username starts with `usernamePrefix`) under `email`, so a retry
 * after a lost insert adopts it rather than opening another. Never a client we didn't make: both must match.
 * Reads the documented GET /reseller/clients (an array or a paginated {data}); undefined when it can't say.
 */
export async function findOurClient(email: string, usernamePrefix: string) {
  for (let page = 1; page <= 10; page++) {
    const r = await call("GET", "/reseller/clients", {
      query: { per_page: "100", page: String(page) },
    });
    if (!r?.ok) return undefined;
    const data = dataOf(r);
    const rows = Array.isArray(data)
      ? data
      : data && typeof data === "object"
        ? (data as { data?: unknown }).data
        : undefined;
    if (!Array.isArray(rows)) return undefined;
    for (const row of rows) {
      const c = row as {
        id?: unknown;
        client_id?: unknown;
        email?: unknown;
        username?: unknown;
      };
      const id = idOf(c.client_id ?? c.id);
      if (
        id &&
        typeof c.email === "string" &&
        c.email.toLowerCase() === email.toLowerCase() &&
        typeof c.username === "string" &&
        c.username.startsWith(usernamePrefix)
      )
        return id;
    }
    const meta = (data && !Array.isArray(data) ? data : {}) as {
      last_page?: unknown;
      next_page_url?: unknown;
    };
    const more =
      typeof meta.last_page === "number"
        ? page < meta.last_page
        : meta.next_page_url
          ? true
          : false;
    if (!more) return undefined;
  }
  return undefined;
}

/**
 * Sets the client's channel count (absolute, so repeating it is harmless; 0 is allowed). VoiceLink's update also
 * wants the client's name and active flag, so they're sent again as they were made.
 */
export async function setClientChannels(
  clientId: string,
  channelCount: number,
  name: { firstName: string; lastName: string },
) {
  const r = await call("POST", `/reseller/client/update/${enc(clientId)}`, {
    json: {
      first_name: name.firstName,
      last_name: name.lastName,
      is_active: 1,
      channel_count: Math.max(0, channelCount),
    },
  });
  if (!r?.ok) warn("client update", r);
  return r?.ok === true;
}

const mapRequest = (didId: string, clientId: string) =>
  call("POST", "/reseller/client/map-did", {
    json: {
      did_id: Number(didId),
      client_id: Number(clientId),
      call_recording: 0,
      user_status: 2,
    },
  });

/** Maps the DID to the client as assigned (user_status 2). */
export async function mapDid(didId: string, clientId: string) {
  const r = await mapRequest(didId, clientId);
  if (!r?.ok) warn("map number", r);
  return r?.ok === true;
}

/**
 * Gives a stock number to a client: map-did when it's on no client, did/reassign when it's on another of ours (call
 * routing is left as it was). "refused" only on a clear 4xx; no reply, a timeout, 429 or a 5xx may have done it.
 */
export async function assignDid(
  didId: string,
  clientId: string,
  mapped: boolean,
) {
  const r = mapped
    ? await call("POST", "/reseller/did/reassign", {
        json: {
          did_id: Number(didId),
          client_id: Number(clientId),
          call_recording: 0,
        },
      })
    : await mapRequest(didId, clientId);
  if (r?.ok) return "assigned" as const;
  warn(mapped ? "reassign number" : "map number", r);
  return r &&
    r.status >= 400 &&
    r.status < 500 &&
    r.status !== 408 &&
    r.status !== 429
    ? ("refused" as const)
    : ("unknown" as const);
}

/** Switches a DID's call routing off (status 0), best effort: ensureRouting switches it on for the next client. */
export async function disableRouting(didId: string) {
  const routes = await call("GET", "/call-routing/list");
  if (!routes?.ok) return warn("routing list", routes);
  const id = idOf(
    rowsOf(dataOf(routes) ?? routes.json).find((x) => idOf(x.did_id) === didId)
      ?.id,
  );
  if (!id) return;
  const r = await call("POST", `/call-routing/update/${enc(id)}`, {
    json: { status: 0 },
  });
  if (!r?.ok) warn("routing off", r);
}

// ---- Call routing and outbound ---------------------------------------------------------------------------------

const rowsOf = (data: unknown): Record<string, unknown>[] => {
  const list = Array.isArray(data)
    ? data
    : data && typeof data === "object"
      ? (data as { data?: unknown }).data
      : undefined;
  return Array.isArray(list)
    ? list.filter(
        (x): x is Record<string, unknown> => !!x && typeof x === "object",
      )
    : [];
};
const idOf = (x: unknown) => {
  if (x === undefined || x === null) return undefined;
  const parsed = z.coerce.string().min(1).max(40).safeParse(x);
  return parsed.success ? parsed.data : undefined;
};

/**
 * Makes sure the workspace's own bot exists at VoiceLink (found by name among the client's bots, created once,
 * updated if its addresses changed) and that the DID's inbound and outbound calls are routed to it (one routing per
 * DID: created, or updated). A bot belongs to a client, and a DID may only use a bot of its own client. Absolute
 * state, so repeating is safe. The bot streams to the runtime with the workspace's ticket in the address.
 */
export async function ensureRouting(b: {
  clientId: string;
  botName: string;
  didId: string;
  didNumber: string;
  wsUrl: string;
  webhookUrl: string;
}) {
  const bots = await call("GET", "/websocket-bot/list", {
    query: { client_id: b.clientId },
  });
  if (!bots?.ok) return (warn("bot list", bots), false);
  const found = rowsOf(dataOf(bots) ?? bots.json).find(
    (x) => x.bot_name === b.botName,
  );
  const bot = {
    bot_name: b.botName,
    websocket_url: b.wsUrl,
    webhook_url: b.webhookUrl,
    status: 1,
    websocket_api: 0,
    audio_format: "alaw",
  };
  let botId = idOf(found?.id);
  if (found && botId) {
    const same =
      found.websocket_url === b.wsUrl &&
      found.webhook_url === b.webhookUrl &&
      idOf(found.status) === "1";
    if (!same) {
      const updated = await call(
        "POST",
        `/websocket-bot/update/${enc(botId)}`,
        { json: bot },
      );
      if (!updated?.ok) return (warn("bot update", updated), false);
    }
  } else {
    const made = await call("POST", "/websocket-bot/create", {
      json: { ...bot, client_id: Number(b.clientId) },
    });
    if (!made?.ok) return (warn("bot create", made), false);
    botId = idOf((dataOf(made) as { id?: unknown } | undefined)?.id);
    if (!botId) {
      const again = await call("GET", "/websocket-bot/list", {
        query: { client_id: b.clientId },
      });
      botId = idOf(
        rowsOf(dataOf(again) ?? []).find((x) => x.bot_name === b.botName)?.id,
      );
    }
  }
  if (!botId) return (console.warn("VoiceLink bot id not found."), false);
  const routes = await call("GET", "/call-routing/list");
  if (!routes?.ok) return (warn("routing list", routes), false);
  const digits = b.didNumber.replace(/\D/g, "");
  const existing = rowsOf(dataOf(routes) ?? routes.json).find(
    (x) =>
      idOf(x.did_id) === b.didId ||
      (typeof x.did_number === "string" &&
        digits.endsWith(x.did_number.replace(/\D/g, "").slice(-10))),
  );
  const routing = {
    for_inbound_call: 3,
    inbound_websocket_bot_id: Number(botId),
    for_outbound_call: 3,
    outbound_websocket_bot_id: Number(botId),
    status: 1,
  };
  const existingId = idOf(existing?.id);
  const r = existingId
    ? await call("POST", `/call-routing/update/${enc(existingId)}`, {
        json: routing,
      })
    : await call("POST", "/call-routing/create", {
        json: { did_id: Number(b.didId), ...routing },
      });
  if (!r?.ok) warn("routing set", r);
  return r?.ok === true;
}

/** Queues one outbound call (`add_lead`): VoiceLink dials `customerNumber` (10 digits) from the DID and streams to wsUrl. */
export async function addLead(l: {
  clientId: string;
  didNumber: string; // 10 digits, no country code
  customerNumber: string; // 10 digits, no country code
  wsUrl: string;
  webhookUrl: string;
  customParameters: Record<string, string>;
}) {
  // How VoiceLink wants our DID written isn't documented (a real account took it with 91): the usual forms are tried
  // while it says it can't find the number (nothing is queued then). client_id names whose number it is.
  const forms = [`91${l.didNumber}`, l.didNumber, `0${l.didNumber}`];
  let r: Reply | undefined;
  for (const did of forms) {
    r = await call("POST", "/add_lead", {
      json: {
        client_id: Number(l.clientId),
        did_number: did,
        customer_number: l.customerNumber,
        country_code: "91",
        websocket_url: l.wsUrl,
        webhook_url: l.webhookUrl,
        custom_parameters: JSON.stringify(l.customParameters),
      },
    });
    if (r?.ok) {
      console.info(
        `VoiceLink add_lead accepted (did_number of ${did.length} digits).`,
      );
      return "ok" as const;
    }
    warn("add_lead", r);
    // VoiceLink's own reason, with emails and long numbers blanked.
    const { message, errors } = reasonsIn(r?.json);
    console.warn(
      `VoiceLink add_lead refused: ${refusalOf({ ...(message ? { message } : {}), ...errors }, undefined)}. Sent did_number of ${did.length} digits.`,
    );
    if (r?.status !== 404 || !/did number not found/i.test(String(message)))
      break;
  }
  // Only a clear refusal is "rejected"; no reply, a timeout, 429 or a 5xx may still have queued the call.
  return r &&
    r.status >= 400 &&
    r.status < 500 &&
    r.status !== 408 &&
    r.status !== 429
    ? ("rejected" as const)
    : ("unknown" as const);
}

// ---- KYC ----------------------------------------------------------------------------------------------------

export type Kyc = {
  status: "pending" | "completed" | "failed";
  step: string; // VoiceLink's current_step: pan, aadhaar, gst or complete
  pan: boolean;
  aadhaar: boolean;
  gst: boolean;
  photoPending: boolean; // the live selfie is still to be uploaded
};

const Flag = z
  .union([z.boolean(), z.number(), z.string()])
  .optional()
  .catch(undefined);
const KycReply = z.looseObject({
  kyc_photo_pending: Flag,
  kyc_status: z.union([z.number(), z.string()]).optional().catch(undefined),
  kyc_status_label: z.string().max(40).optional().catch(undefined),
  is_complete: Flag,
  current_step: z.string().max(20).optional().catch(undefined),
  pan_verified: Flag,
  aadhaar_verified: Flag,
  gst_verified: Flag,
  pan_match_status: Flag,
  documents: z
    .looseObject({
      pan: z.looseObject({ uploaded: Flag }).optional().catch(undefined),
      aadhaar: z.looseObject({ uploaded: Flag }).optional().catch(undefined),
    })
    .optional()
    .catch(undefined),
});
const yes = (v: unknown) => v === true || v === 1 || v === "1" || v === "true";

/**
 * The client's KYC as VoiceLink has it. Only status fields are read (never the documents or what was verified).
 * Verified only when VoiceLink's status label says Verified or Approved; a label that says rejected or failed is
 * "failed"; anything else is "pending".
 */
export async function kycStatus(clientId: string): Promise<Kyc | undefined> {
  const r = await call("GET", "/reseller/kyc/status", {
    query: { client_id: clientId },
  });
  const parsed = r?.ok ? KycReply.safeParse(dataOf(r)) : undefined;
  if (!parsed?.success) {
    warn("KYC status read", r);
    if (r?.ok)
      console.warn(`VoiceLink KYC status reply shape: ${shapeOf(r.json)}`);
    return undefined;
  }
  const k = parsed.data;
  const raw = String(k.kyc_status ?? "");
  // Verified only on an explicit signal: a bare number (kyc_status: 1) is never trusted, it counts as pending.
  const photoPending = yes(k.kyc_photo_pending);
  // VoiceLink's own overall status decides, the one the reseller panel shows: verified exactly when it labels the
  // client Verified (or Approved). The separate step flags and is_complete never approve or block.
  const label = (k.kyc_status_label ?? "").trim();
  const completed = /^(fully )?(verified|approved)$/i.test(label);
  const failed =
    !completed && /reject|fail|declin/i.test(k.kyc_status_label ?? "");
  if (!completed && !failed && raw !== "0")
    console.warn(
      `VoiceLink KYC status not recognised. Reply shape: ${shapeOf(r?.json)}`,
    );
  // VoiceLink calls the not-yet-started step "register"; ours is empty. The selfie is only the step once the rest are
  // done: it must not hide the earlier forms while it's merely still owed.
  const at = k.current_step ?? "";
  const current = /regist|detail/i.test(at) ? "" : at;
  // Progress flags only, never a value: shows where VoiceLink has a verification that seems stuck.
  console.warn(
    `VoiceLink KYC state: step=${at.slice(0, 20) || "-"} status=${raw.slice(0, 4) || "-"} label=${label.slice(0, 30) || "-"} isComplete=${yes(k.is_complete)} panVerified=${yes(k.pan_verified)} panMatch=${Number(k.pan_match_status ?? -1)} panDoc=${yes(k.documents?.pan?.uploaded)} aadhaarVerified=${yes(k.aadhaar_verified)} aadhaarDoc=${yes(k.documents?.aadhaar?.uploaded)} photoPending=${photoPending} complete=${completed}`,
  );
  return {
    status: completed ? "completed" : failed ? "failed" : "pending",
    step: completed
      ? "complete"
      : photoPending && current === "complete"
        ? "photo"
        : current,
    pan: yes(k.pan_verified),
    aadhaar: yes(k.aadhaar_verified),
    gst: yes(k.gst_verified),
    photoPending,
  };
}

export type StepResult =
  | { ok: true; redirect?: string; notice?: string }
  | { ok: false; error: string; missing?: string[] };

const REFUSED =
  "VoiceLink couldn't be reached or refused that. Check the details and try again.";

/** One KYC call with the client's id: the person's data goes through as sent and is neither kept nor logged. */
async function kycStep(
  step: string,
  path: string,
  clientId: string,
  fields: Record<string, unknown>,
): Promise<StepResult> {
  const r = await call("POST", `/reseller/kyc/${path}`, {
    json: { client_id: clientId, ...fields },
  });
  if (r?.ok) {
    const data = dataOf(r) as
      { redirect_url?: unknown; pan_match_status?: unknown } | undefined;
    const url = data?.redirect_url;
    return {
      ok: true,
      redirect: typeof url === "string" ? url : undefined,
      // 3: the PAN provider is down or still checking; the flow carries on
      ...(String(data?.pan_match_status) === "3" && {
        notice: "PAN check in progress; you can continue.",
      }),
    };
  }
  warn(`KYC ${step}`, r);
  const missing = (dataOf(r) as { missing_documents?: unknown } | undefined)
    ?.missing_documents;
  return {
    ok: false,
    error: said(r) ?? REFUSED,
    missing: Array.isArray(missing)
      ? missing.filter((m): m is string => typeof m === "string").slice(0, 5)
      : undefined,
  };
}

export type Registration = {
  terms: true; // the person ticked VoiceLink's terms (the server refuses otherwise)
  accountType: "individual" | "business";
  businessName?: string;
  fullName: string;
  phone: string;
  billingAddress: string;
  state: string; // the state's name as VoiceLink lists it (the spec takes text, up to 100 characters)
  city: string; // the city's name, likewise
  pincode: string;
};

export const kycRegister = (clientId: string, d: Registration) =>
  kycStep("register", "step-1-register-details", clientId, {
    term_and_condition: d.terms,
    account_type: d.accountType,
    business_name: d.businessName,
    full_name: d.fullName,
    phone: d.phone,
    billing_address: d.billingAddress,
    state: d.state,
    city: d.city,
    pincode: d.pincode,
  });

export const kycPan = (clientId: string, holder: string, number: string) =>
  kycStep("PAN", "step-2-pan-verify", clientId, {
    pan_holder_name: holder,
    pan_number: number,
  });

export const kycAadhaarStart = (clientId: string, redirectUrl: string) =>
  kycStep("Aadhaar", "step-3-aadhaar-init", clientId, {
    redirect_url: redirectUrl,
  });

export const kycGst = (clientId: string, gst: string) =>
  kycStep("GST", "step-4-gst-verify", clientId, { gst_number: gst });

export const kycFinalSubmit = (clientId: string) =>
  kycStep("final submit", "final-submit", clientId, {});

// user_photo is the live selfie: it clears the photo-pending gate. No location is sent (both coordinates are optional).
export const DOCUMENT_TYPES = ["pan", "aadhaar", "gst", "user_photo"] as const;
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;
export const DOCUMENT_MIME = ["image/jpeg", "image/png", "application/pdf"];

/** Passes one KYC document through to VoiceLink (multipart); never written anywhere here. */
export async function kycUpload(
  clientId: string,
  type: (typeof DOCUMENT_TYPES)[number],
  file: Blob,
  name: string,
): Promise<StepResult> {
  const form = new FormData();
  form.set("client_id", clientId);
  form.set("document_type", type);
  form.set("document", file, name);
  const r = await call("POST", "/reseller/kyc/upload-document", { form });
  if (r?.ok) {
    console.warn(`VoiceLink KYC document upload accepted (${type}).`);
    return { ok: true };
  }
  warn("KYC document upload", r);
  return { ok: false, error: said(r) ?? REFUSED };
}

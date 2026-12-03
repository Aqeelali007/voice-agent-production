import { z } from "zod";

import { vobizParent } from "@/env";
import { signatureMatches } from "@/server/billing/razorpay";
import { toE164 } from "@/server/telephony/vobiz";

// Our parent Vobiz account's API (https://www.vobiz.ai/docs, partner and phone-number pages), for platform-supplied
// numbers: sub-accounts, KYC sessions, the parent's own numbers (our stock), assigning a number to a sub-account and
// taking it back, and wiring. Numbers are only ever bought or released on Vobiz by the admin, in Vobiz's portal:
// nothing here buys or releases one. The parent's credentials come only from the environment, travel only in
// headers, and nothing here logs them or a body (failed reads log their HTTP status and the reply's shape only).
// The docs spell these paths with different casing on different pages; they're all here so they're easy to fix.

const API = "https://api.vobiz.ai/api/v1";
const enc = encodeURIComponent;
const PATHS = {
  subAccounts: (p: string) => `/accounts/${enc(p)}/sub-accounts/`,
  kycSessions: (sub: string) => `/sub-accounts/${enc(sub)}/kyc-sessions`,
  kycStatus: (sub: string) => `/sub-accounts/${enc(sub)}/kyc/status`,
  numbers: (p: string) => `/Account/${enc(p)}/numbers`, // the parent's numbers, its sub-accounts' included
  assign: (p: string, e164: string) =>
    `/account/${enc(p)}/numbers/${enc(e164)}/assign-subaccount`, // POST assigns, DELETE takes it back
  applications: (p: string) => `/Account/${enc(p)}/Application/`,
  attach: (p: string, e164: string) =>
    `/Account/${enc(p)}/numbers/${enc(e164)}/application`,
};

/** One request as the parent account: its status and JSON body, or undefined when Vobiz couldn't be reached. */
async function partner(
  method: "GET" | "POST" | "DELETE",
  path: (parent: string) => string,
  body?: Record<string, unknown>,
) {
  const parent = vobizParent();
  if (!parent) return undefined;
  const response = await fetch(`${API}${path(parent.authId)}`, {
    method,
    headers: {
      "X-Auth-ID": parent.authId,
      "X-Auth-Token": parent.token,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15_000),
  }).catch(() => undefined);
  if (!response) return undefined;
  const json: unknown = await response.json().catch(() => undefined);
  return { ok: response.ok, status: response.status, json };
}

const Id = z.string().min(1).max(128);

const SubAccount = z.object({
  auth_credentials: z.object({
    auth_id: Id,
    auth_token: z.string().min(8).max(256),
  }),
});

/** Creates the workspace's sub-account; its token is shown only now, so the caller seals it at once. */
export async function createSubAccount(name: string, email: string) {
  const r = await partner("POST", PATHS.subAccounts, {
    name: name.slice(0, 100),
    email,
    kyc_mode: "customer_use",
  });
  const parsed = r?.ok ? SubAccount.safeParse(r.json) : undefined;
  return parsed?.success
    ? {
        authId: parsed.data.auth_credentials.auth_id,
        token: parsed.data.auth_credentials.auth_token,
      }
    : undefined;
}

const KycStart = z.object({ session_id: Id, widget_url: z.url() });

/** A new KYC session for the sub-account (it revokes the previous one): its id and Vobiz's hosted page. */
export async function startKycSession(
  subAuthId: string,
  redirectUrl: string,
  webhookUrl: string,
) {
  const r = await partner("POST", () => PATHS.kycSessions(subAuthId), {
    account_auth_id: subAuthId,
    flow_type: "redirect",
    redirect_url: redirectUrl,
    webhook_url: webhookUrl,
  });
  const parsed = r?.ok ? KycStart.safeParse(r.json) : undefined;
  if (!parsed?.success) return undefined;
  const widget = new URL(parsed.data.widget_url);
  // We send the browser there: only to Vobiz, over https, never wherever a reply says.
  if (
    widget.protocol !== "https:" ||
    !(widget.hostname === "vobiz.ai" || widget.hostname.endsWith(".vobiz.ai"))
  )
    return undefined;
  return { sessionId: parsed.data.session_id, widgetUrl: widget.toString() };
}

// Only these fields are read: names, masked PAN/Aadhaar and other verification details are never parsed, kept or
// logged. Vobiz's live reply (seen 2026-11-25) is {auth_id, kyc_status: "verified", …}; its docs show
// {sub_account_id, overall_status, kyc_calls_blocked}. Both are read; kyc_calls_blocked wins when present.
const KycStatus = z
  .object({
    auth_id: Id.optional(),
    sub_account_id: Id.optional(),
    kyc_status: z.string().max(40).optional(),
    overall_status: z.string().max(40).optional(),
    kyc_calls_blocked: z.boolean().optional(),
  })
  .refine(
    (k) => k.kyc_status !== undefined || k.kyc_calls_blocked !== undefined,
  );

/**
 * A reply's structure for the log: field names and types, booleans, and only short values of fields named like an
 * enum (…status, …mode, …type). Other strings show as "string", so PAN, Aadhaar, names or tokens never reach the log.
 */
export function shapeOf(value: unknown, key = "", depth = 0): string {
  if (value === undefined) return "not JSON";
  if (value === null || typeof value === "boolean") return String(value);
  if (typeof value === "string")
    return /(status|mode|type)$/i.test(key) && value.length <= 30
      ? JSON.stringify(value)
      : "string";
  if (typeof value !== "object") return typeof value;
  if (depth >= 4) return Array.isArray(value) ? "[…]" : "{…}";
  if (Array.isArray(value))
    return `[${value.length} × ${value.length ? shapeOf(value[0], key, depth + 1) : "?"}]`;
  return `{${Object.entries(value)
    .map(([k, v]) => `${k}: ${shapeOf(v, k, depth + 1)}`)
    .join(", ")}}`;
}

/** The sub-account's KYC as Vobiz has it now (the parent's view), or undefined, logging only the HTTP status. */
export async function getKycStatus(subAuthId: string) {
  const r = await partner("GET", () => PATHS.kycStatus(subAuthId));
  const parsed = r?.ok ? KycStatus.safeParse(r.json) : undefined;
  if (!parsed?.success) {
    console.warn(
      `Vobiz KYC status read failed (HTTP ${r?.status ?? "no answer"}).${r?.ok ? ` Reply shape: ${shapeOf(r.json)}` : ""}`,
    );
    return undefined;
  }
  const k = parsed.data;
  const verified =
    k.kyc_calls_blocked !== undefined
      ? !k.kyc_calls_blocked
      : k.kyc_status === "verified";
  return {
    subAccountId: k.sub_account_id ?? k.auth_id,
    status: verified
      ? ("verified" as const)
      : (k.kyc_status ?? k.overall_status) === "failed"
        ? ("failed" as const)
        : ("pending" as const),
  };
}

/** True when the KYC webhook's X-Vobiz-Signature is "sha256=" + the hex HMAC-SHA256 of the raw body, parent token. */
export function kycWebhookSigned(rawBody: string, header: string | null) {
  const parent = vobizParent();
  const hex = header?.startsWith("sha256=") ? header.slice(7) : undefined;
  return Boolean(parent && hex && signatureMatches(rawBody, hex, parent.token));
}

// The parent's numbers list (docs: list-account-phone-numbers) gives each number's owner as `account_id`; the number
// object's page calls it `auth_id`. Either is read, as long as it's a string (Vobiz's KYC reply has a numeric
// account_id). A number without a readable owner is never offered.
const ParentNumber = z.looseObject({
  e164: z.string().min(1).max(20),
  auth_id: z.unknown().optional(),
  account_id: z.unknown().optional(),
  status: z.string().max(40).optional(),
  is_blocked: z.boolean().optional(),
  // Live (2026-11-26): a trial account's trial number is listed, but assigning it fails with "access denied: number
  // not owned by master account", so it's never stock.
  is_trial_number: z.boolean().optional(),
});
const ParentNumbers = z.object({
  items: z.array(z.unknown()),
  per_page: z.number().int().positive().optional().catch(undefined),
  total: z.number().optional().catch(undefined), // only a hint: a reply without it, or with an odd one, still parses
});
const PER_PAGE = 100;

// Live (2026-11-26) only a trial account's lent trial number has been seen, with account_id "" (and it's excluded as
// a trial number). Assumed, unverified: account_id names the sub-account a number is linked to, so "" with no
// auth_id is the parent's own. If that's wrong, assigning is refused and refunded at once (and logged), so the
// first real stock number confirms it. Anything else unreadable stays unknown and is never offered.
const ownerOf = (n: z.infer<typeof ParentNumber>) =>
  [n.auth_id, n.account_id].find(
    (id): id is string => typeof id === "string" && Id.safeParse(id).success,
  ) ??
  (n.account_id === "" && n.auth_id === undefined
    ? vobizParent()?.authId
    : undefined);

/** Why an item's owner can't be read, without its values: each owner field's type, length, prefix, parent match. */
function itemFacts(raw: unknown, parsed: z.ZodSafeParseResult<unknown>) {
  const parent = vobizParent()?.authId;
  const fact = (v: unknown) =>
    typeof v !== "string"
      ? typeof v
      : v === ""
        ? "empty text"
        : `text, ${v.length} chars` +
          (/^[A-Z]{2}_/.test(v) ? `, starts ${v.slice(0, 3)}` : "") +
          (v === parent
            ? ", equals our parent's Auth ID"
            : ", not our parent's Auth ID");
  const r = (raw ?? {}) as Record<string, unknown>;
  return (
    `account_id: ${fact(r.account_id)}; auth_id: ${fact(r.auth_id)}` +
    (parsed.success
      ? ""
      : `; parse problems: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.code}`).join(", ")}`)
  );
}

/**
 * One page of the parent's numbers whose digits contain `search` (empty: all), each in E.164 with its owner's Auth
 * ID (the parent's own, or a sub-account's), or undefined when Vobiz couldn't be read. `more` when another page may
 * follow. A 200 whose shape we can't read is logged with its shape only (never a value), for the admin to report.
 */
async function parentNumbers(search: string, page: number, perPage = PER_PAGE) {
  const query = new URLSearchParams({
    search,
    page: String(page),
    per_page: String(perPage),
  });
  const r = await partner("GET", (p) => `${PATHS.numbers(p)}?${query}`);
  if (!r?.ok) return undefined;
  const list = ParentNumbers.safeParse(r.json);
  const items = list.success
    ? list.data.items.map((item) => ParentNumber.safeParse(item))
    : [];
  const unreadable = items.findIndex(
    (n) => !n.success || ownerOf(n.data) === undefined,
  );
  if (!list.success || unreadable >= 0)
    console.warn(
      `Vobiz numbers list not fully readable (HTTP ${r.status}). Reply shape: ${shapeOf(r.json)}` +
        (list.success && unreadable >= 0
          ? ` First unreadable item: ${itemFacts(list.data.items[unreadable], items[unreadable])}`
          : ""),
    );
  if (!list.success) return undefined;
  const { per_page: size = perPage, total } = list.data;
  const seen = (page - 1) * size + items.length;
  const more =
    items.length > 0 &&
    (total === undefined ? items.length >= size : seen < total);
  const numbers = items.flatMap((n) => {
    // Vobiz may write numbers with or without the "+".
    const e164 = n.success ? toE164(n.data.e164) : undefined;
    return e164 && n.success
      ? [
          {
            e164,
            owner: ownerOf(n.data),
            usable: n.data.status === undefined || n.data.status === "active",
            blocked: n.data.is_blocked === true,
            trial: n.data.is_trial_number === true,
          },
        ]
      : [];
  });
  return { numbers, more };
}

/**
 * One page of our stock: the parent's own numbers (not assigned to any sub-account), active and not blocked, whose
 * digits contain `search`. Whether a workspace here holds one is for the caller to check.
 */
export async function stockNumbers(search: string, page = 1) {
  const parent = vobizParent();
  const found = parent && (await parentNumbers(search, page));
  if (!found) return undefined;
  return {
    numbers: found.numbers
      .filter(
        (n) => n.owner === parent.authId && n.usable && !n.blocked && !n.trial,
      )
      .map((n) => n.e164),
    more: found.more,
  };
}

/**
 * Who holds `e164` on Vobiz: the Auth ID of the parent or of the sub-account it's assigned to; null when the parent's
 * list doesn't have it; undefined when Vobiz couldn't say.
 */
export async function numberOwner(e164: string) {
  // Searched by its digits with the country code, compared in E.164.
  const found = await parentNumbers(e164.slice(1), 1, 25);
  if (!found) return undefined;
  const number = found.numbers.find((n) => n.e164 === e164);
  return number ? number.owner : null;
}

const NOT_ASSIGNED = new Set([400, 404, 410, 422]);

/**
 * Logs why Vobiz refused a number step: the HTTP status and only Vobiz's own error fields (error, code, message,
 * detail; short text), with the number masked to its last 4 digits. Never the request or other reply fields.
 */
function logRefusal(
  step: string,
  e164: string,
  r: Awaited<ReturnType<typeof partner>>,
) {
  const body = (r?.json ?? {}) as Record<string, unknown>;
  const said = ["error", "code", "message", "detail"]
    .filter((k) => typeof body[k] === "string" && body[k])
    .map(
      (k) =>
        `${k}: ${String(body[k]).slice(0, 200).replaceAll(e164.slice(1), "…")}`,
    )
    .join("; ");
  console.warn(
    `Vobiz refused to ${step} …${e164.slice(-4)} (HTTP ${r?.status ?? "no answer"})${said ? `: ${said}` : ""}`,
  );
}

/**
 * Gives one of the parent's numbers to the sub-account. "refused" only on a definite 4xx (404: not in the parent's
 * pool); a timeout, 409, 429, 5xx or no answer is "unknown": it may have gone through, so ask numberOwner.
 */
export async function assignToSubAccount(e164: string, subAuthId: string) {
  const r = await partner("POST", (p) => PATHS.assign(p, e164), {
    sub_account_id: subAuthId,
  });
  if (r?.ok) return "assigned" as const;
  logRefusal("assign to a sub-account", e164, r);
  return r && NOT_ASSIGNED.has(r.status)
    ? ("refused" as const)
    : ("unknown" as const);
}

/**
 * Takes the number back from the sub-account into the parent's pool; true once it's out of the sub-account's hands.
 * Vobiz refuses (409 did_cool_off_in_effect) for 15 days after the number's last call: false, so the daily job
 * asks again. After any other refusal, the parent's list must show the parent or another account holding it. A
 * number the list leaves out counts only after a 404: the list may be out of date or not show sub-account numbers.
 */
export async function unassignFromSubAccount(e164: string, subAuthId: string) {
  const r = await partner("DELETE", (p) => PATHS.assign(p, e164));
  if (r?.ok) return true;
  logRefusal("unlink from the sub-account", e164, r);
  if (!r || r.status === 409) return false;
  const owner = await numberOwner(e164);
  if (owner === null) return r.status === 404;
  return owner !== undefined && owner !== subAuthId;
}

const Application = z.looseObject({ app_id: Id });

/** The sub-account's Application, whose answer and hangup URLs are ours; its app id. */
export async function createApplication(
  subAuthId: string,
  name: string,
  urls: { answer: string; hangup: string },
) {
  const r = await partner("POST", PATHS.applications, {
    app_name: name.slice(0, 60),
    answer_url: urls.answer,
    answer_method: "POST",
    hangup_url: urls.hangup,
    hangup_method: "POST",
    sub_account: subAuthId,
  });
  const parsed = r?.ok ? Application.safeParse(r.json) : undefined;
  return parsed?.success ? parsed.data.app_id : undefined;
}

/** Points the number's calls at the Application. */
export async function attachApplication(e164: string, appId: string) {
  const r = await partner("POST", (p) => PATHS.attach(p, e164), {
    application_id: appId,
  });
  if (!r?.ok) logRefusal("attach the app to", e164, r);
  return r?.ok === true;
}

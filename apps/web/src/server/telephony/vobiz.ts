import { createHmac, timingSafeEqual } from "node:crypto";

import { z } from "zod";

import { readLimited } from "@/server/request-body";

// Vobiz's side of the phone line, without the database: reading its form-encoded callbacks, checking their
// signatures, and the XML we answer with. Docs: https://www.vobiz.ai/docs/concepts/validating-callbacks and
// https://www.vobiz.ai/docs/xml/stream/initiate.

export const ANSWER_PATH = "/api/telephony/vobiz/answer";
export const HANGUP_PATH = "/api/telephony/vobiz/hangup";
export const TRANSFER_PATH = "/api/telephony/vobiz/transfer"; // the caller's new XML: a Dial to the person
export const TRANSFER_RESULT_PATH = "/api/telephony/vobiz/transfer-result"; // the Dial's callbacks
export const KYC_WEBHOOK_PATH = "/api/telephony/vobiz/kyc"; // our parent account's KYC session events

export const VOBIZ_MAX_SECONDS = 4 * 60 * 60; // Vobiz's own default limit on a call

const MAX_BODY = 16 * 1024; // a callback is a few hundred bytes of form fields
const FIELDS = [
  "CallUUID",
  "From",
  "To",
  "Direction",
  "DialStatus", // the Dial's action: completed, busy, failed, timeout, no-answer, cancel
  "DialAction", // the Dial's callbackUrl: answer, connected, digits, hangup
] as const;
export type CallbackFields = Partial<Record<(typeof FIELDS)[number], string>>;

/** The callback's known fields (others are ignored), or undefined when the body is too big to be one. */
export async function readCallback(
  request: Request,
): Promise<CallbackFields | undefined> {
  const body = await readLimited(request, MAX_BODY);
  if (body === undefined) return undefined;
  const form = new URLSearchParams(body);
  const fields: CallbackFields = {};
  for (const name of FIELDS) {
    const value = form.get(name)?.trim();
    if (value && value.length <= 128) fields[name] = value;
  }
  return fields;
}

const E164 = /^\+[1-9][0-9]{7,14}$/;

/** The number in E.164 (+ and 8 to 15 digits), from forms like "+91 80481 23456" or Vobiz's "918048123456". */
export function toE164(raw: string | undefined) {
  const compact = (raw ?? "").replace(/[\s().-]/g, "");
  const number = compact.startsWith("+") ? compact : `+${compact}`;
  return E164.test(number) ? number : undefined;
}

/** The caller as the call list shows it: the last 4 digits only. */
export function maskCaller(raw: string | undefined) {
  const digits = (raw ?? "").replace(/\D/g, "");
  return digits.length >= 4 ? `••••${digits.slice(-4)}` : null;
}

const hmac = (key: string, message: string) =>
  createHmac("sha256", key).update(message).digest();

/**
 * True when the callback was signed with the account's auth token: V3 (url + "." + nonce), or V2 (url + nonce)
 * when V3 is absent. `url` is our configured address for the route, without a query string; the body isn't signed.
 */
export function verifySignature(headers: Headers, url: string, token: string) {
  const version = headers.get("x-vobiz-signature-v3") ? "v3" : "v2";
  const signature = headers.get(`x-vobiz-signature-${version}`);
  const nonce = headers.get(`x-vobiz-signature-${version}-nonce`);
  if (!signature || !nonce || !token) return false;
  const expected = hmac(
    token,
    version === "v3" ? `${url}.${nonce}` : `${url}${nonce}`,
  );
  const given = Buffer.from(signature, "base64");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** For tests and the fake Vobiz: the headers Vobiz would send. */
export function signCallback(url: string, token: string, nonce: string) {
  return {
    "x-vobiz-signature-v3": hmac(token, `${url}.${nonce}`).toString("base64"),
    "x-vobiz-signature-v3-nonce": nonce,
    "x-vobiz-signature-v2": hmac(token, `${url}${nonce}`).toString("base64"),
    "x-vobiz-signature-v2-nonce": nonce,
  };
}

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&apos;",
};
export const escapeXml = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ESCAPES[c]!);

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8"?>';

export const HANGUP_XML = `${XML_HEAD}<Response><Hangup/></Response>`;

/**
 * Streams the call both ways to the runtime's WebSocket. keepCallAlive="true" makes the Stream run alone until it
 * disconnects (Vobiz /docs/xml/stream: "subsequent XML elements run only after the stream disconnects"; without it
 * the call reaches the end of the XML at once and hangs up). Nothing follows it, so the call ends when the stream
 * does: the runtime's "stop", or the socket closing. The runtime also asks the dashboard to hang up (REST).
 */
export const streamXml = (websocketUrl: string) =>
  `${XML_HEAD}<Response><Stream bidirectional="true" keepCallAlive="true" contentType="audio/x-l16;rate=16000">${escapeXml(websocketUrl)}</Stream></Response>`;

/**
 * Dials the person a call is handed to (Vobiz /docs/xml/dial): `callerId` must be one of the account's numbers.
 * `resultUrl` gets both the Dial's live B-leg events (callbackUrl: DialAction answer/connected/hangup) and its
 * final result (action, with DialStatus), whose XML then continues the caller's call (redirect="true").
 */
export const dialXml = (d: {
  callerId: string;
  number: string;
  timeoutSecs: number;
  timeLimitSecs: number; // the longest the person's leg may last once answered
  resultUrl: string;
}) => {
  const url = escapeXml(d.resultUrl);
  return `${XML_HEAD}<Response><Dial callerId="${escapeXml(d.callerId)}" timeout="${d.timeoutSecs}" timeLimit="${d.timeLimitSecs}" action="${url}" method="POST" redirect="true" callbackUrl="${url}" callbackMethod="POST"><Number>${escapeXml(d.number)}</Number></Dial></Response>`;
};

const VOBIZ_API = "https://api.vobiz.ai/api/v1/Account";

const OwnedNumbers = z.object({
  items: z.array(z.looseObject({ e164: z.string() })),
});

/**
 * Whether the account owns `e164` (Vobiz's numbers API, searched by the number:
 * https://www.vobiz.ai/docs/account-phone-number/list-account-phone-numbers); undefined when Vobiz couldn't say.
 */
export async function vobizOwnsNumber(
  account: { authId: string; token: string },
  e164: string,
) {
  const query = new URLSearchParams({ search: e164, per_page: "25" });
  const response = await fetch(
    `${VOBIZ_API}/${encodeURIComponent(account.authId)}/numbers?${query}`,
    {
      headers: {
        "X-Auth-ID": account.authId,
        "X-Auth-Token": account.token,
        "Content-Type": "application/json",
      },
      signal: AbortSignal.timeout(15_000),
    },
  ).catch(() => undefined);
  if (!response?.ok) {
    await response?.body?.cancel().catch(() => undefined);
    return undefined;
  }
  const found = OwnedNumbers.safeParse(
    await response.json().catch(() => undefined),
  );
  return found.success
    ? found.data.items.some((n) => n.e164 === e164)
    : undefined;
}

/**
 * One request to the workspace's Vobiz account (REST, https://www.vobiz.ai/docs/call/overview): its status, or
 * undefined when Vobiz couldn't be reached. `path` is under the account, e.g. "Call/". The token goes in a header
 * only; nothing here logs it or the response's body.
 */
export async function vobizRequest(
  account: { authId: string; token: string },
  method: "POST" | "DELETE",
  path: string,
  body?: Record<string, unknown>,
) {
  const response = await fetch(
    `${VOBIZ_API}/${encodeURIComponent(account.authId)}/${path}`,
    {
      method,
      headers: {
        "X-Auth-ID": account.authId,
        "X-Auth-Token": account.token,
        "Content-Type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    },
  ).catch(() => undefined);
  await response?.body?.cancel().catch(() => undefined); // nothing in it is used
  return response?.status;
}

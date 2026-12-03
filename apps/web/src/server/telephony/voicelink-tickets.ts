import { createHmac, timingSafeEqual } from "node:crypto";

import { z } from "zod";

import { env } from "@/env";

// Short, signed addresses for VoiceLink: its bot and `add_lead` take URLs of at most 255 characters, so the
// credentials in them are tickets, not session tokens. A workspace ticket (the workspace's bot, and its status
// webhook) names the workspace; a call ticket (one outbound call) names the workspace and the call. Both are HMACs
// over RUNTIME_SECRET, truncated to 22 characters (132 bits), compared in constant time. The runtime trades a
// ticket for the real session token at /api/runtime/telephony/voicelink/connect.

const Uuid = z.uuid();
const TAG = 22;

const secret = () => {
  const value = env("RUNTIME_SECRET");
  return value && value.length >= 32 ? value : undefined;
};

const mac = (key: string, message: string) =>
  createHmac("sha256", key).update(message).digest("base64url").slice(0, TAG);

const same = (a: string, b: string) =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** The workspace's ticket; undefined while RUNTIME_SECRET isn't set. */
export function workspaceTicket(org: string) {
  const key = secret();
  return key ? `${org}.${mac(key, `voicelink-ws:${org}`)}` : undefined;
}

/** The workspace a ticket is for, if we signed it; undefined otherwise. */
export function readWorkspaceTicket(ticket: string | null | undefined) {
  const key = secret();
  const [org, tag, ...rest] = (ticket ?? "").split(".");
  if (!key || !org || !tag || rest.length || !Uuid.safeParse(org).success)
    return undefined;
  return same(tag, mac(key, `voicelink-ws:${org}`)) ? org : undefined;
}

/** One outbound call's ticket; undefined while RUNTIME_SECRET isn't set. */
export function callTicket(org: string, call: string) {
  const key = secret();
  return key
    ? `${org}.${call}.${mac(key, `voicelink-call:${org}:${call}`)}`
    : undefined;
}

/** The workspace and call a call ticket is for, if we signed it; undefined otherwise. */
export function readCallTicket(ticket: string | null | undefined) {
  const key = secret();
  const [org, call, tag, ...rest] = (ticket ?? "").split(".");
  if (
    !key ||
    !org ||
    !call ||
    !tag ||
    rest.length ||
    !Uuid.safeParse(org).success ||
    !Uuid.safeParse(call).success
  )
    return undefined;
  return same(tag, mac(key, `voicelink-call:${org}:${call}`))
    ? { org, call }
    : undefined;
}

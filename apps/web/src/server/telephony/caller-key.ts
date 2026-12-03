import { createHmac } from "node:crypto";

import { env } from "@/env";
import { toE164 } from "@/server/telephony/vobiz";

/**
 * A keyed, workspace-scoped fingerprint of the caller's number, stored on the call and on the calendar events the
 * agent books for them, so later look-ups, moves and cancellations can prove the same caller is asking. It is a
 * one-way HMAC (RUNTIME_SECRET), so neither the call row nor Google ever holds the number. Undefined when the
 * number is unknown or the secret isn't set; callers must then refuse, never fall back to the model's input.
 */
export function callerKey(org: string, raw: string | undefined) {
  const number = toE164(raw);
  const secret = env("RUNTIME_SECRET");
  if (!number || !secret || secret.length < 32) return undefined;
  return createHmac("sha256", secret)
    .update(`caller-key:${org}:${number}`)
    .digest("hex");
}

/**
 * A browser rehearsal's caller key: bound to the signed-in tester, in a namespace a phone number can never fall in
 * ("rehearse:" is not an E.164 number), so a tester sees only what their own rehearsals booked.
 */
export function rehearsalKey(org: string, userId: string) {
  const secret = env("RUNTIME_SECRET");
  if (!secret || secret.length < 32) return undefined;
  return createHmac("sha256", secret)
    .update(`caller-key:${org}:rehearse:${userId}`)
    .digest("hex");
}

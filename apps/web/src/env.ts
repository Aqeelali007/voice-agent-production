import path from "node:path";

import { loadEnvConfig } from "@next/env";

// Settings shared with the voice service (vendor keys, the model, DATA_DIR) live in the repo-root .env (see
// .env.example). Next.js only reads .env files in apps/web, so read the root one here; apps/web is the
// working directory of every script in this workspace.
const { combinedEnv } = loadEnvConfig(`${process.cwd()}/../..`, false, {
  info: () => {},
  error: console.error,
});

/** A server-side setting: real environment variables win over the repo-root .env. */
export function env(name: string): string | undefined {
  return process.env[name] || combinedEnv[name] || undefined;
}

/** Where uploaded documents live (`documents/<organization>/<document>`); the knowledge worker reads it too. */
export const DATA_DIR =
  env("DATA_DIR") ?? path.resolve(process.cwd(), "..", "..", "data");

/** An http(s) or ws(s) address without a trailing slash, or undefined when it's missing or malformed. */
function address(name: string, protocols: string[]) {
  const value = env(name);
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (!protocols.includes(url.protocol) || url.search || url.hash)
      return undefined;
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return undefined;
  }
}

// In production the phone line's addresses must be encrypted: Vobiz's signatures and our tokens travel in them.
const production = () => process.env.NODE_ENV === "production";

/** This app's own public origin (where OAuth providers redirect back to), e.g. https://app.example.com. */
export const appBaseUrl = () =>
  address("BETTER_AUTH_URL", ["https:", "http:"]) ??
  publicBaseUrl() ??
  "http://localhost:3000";

/**
 * The platform's own Google OAuth client for the Calendar/Sheets integrations (operator-owned, separate from the
 * sign-in GOOGLE_CLIENT_ID). Undefined until both are set; customers never see or enter these.
 */
export function googleIntegrationClient() {
  const clientId = env("GOOGLE_INTEGRATION_CLIENT_ID");
  const clientSecret = env("GOOGLE_INTEGRATION_CLIENT_SECRET");
  return clientId && clientSecret
    ? {
        clientId,
        clientSecret,
        redirectUri: address("GOOGLE_INTEGRATION_REDIRECT_URI", [
          "https:",
          "http:",
        ]),
      }
    : undefined;
}

/** The dashboard's public address that Vobiz posts calls to, e.g. https://app.example.com (https in production). */
export const publicBaseUrl = () =>
  address("PUBLIC_BASE_URL", production() ? ["https:"] : ["https:", "http:"]);

/** The voice runtime's public WebSocket address that Vobiz streams calls to (https becomes wss; wss in production). */
export const runtimePublicWsUrl = () =>
  address(
    "RUNTIME_PUBLIC_URL",
    production() ? ["https:", "wss:"] : ["https:", "http:", "wss:", "ws:"],
  )?.replace(/^http/, "ws");

/** Razorpay's API keys, for credit top-ups; undefined until both are set (payments then aren't offered). */
export function razorpayKeys() {
  const keyId = env("RAZORPAY_KEY_ID");
  const keySecret = env("RAZORPAY_KEY_SECRET");
  return keyId && keySecret ? { keyId, keySecret } : undefined;
}

/** Our parent Vobiz account, which creates each workspace's sub-account; undefined until both are set. */
export function vobizParent() {
  const authId = env("VOBIZ_PARENT_AUTH_ID");
  const token = env("VOBIZ_PARENT_AUTH_TOKEN");
  return authId && token ? { authId, token } : undefined;
}

const positiveInt = (name: string) => {
  const value = env(name)?.trim();
  return value && /^[1-9]\d{0,8}$/.test(value) ? Number(value) : undefined;
};

/** The one monthly rent of every platform-supplied number, in paise; undefined until set. */
export const numberMonthlyPaise = () =>
  positiveInt("NUMBER_MONTHLY_PRICE_PAISE");

/** What a minute of a call on a platform-supplied number costs, all in, in paise; undefined until set. */
export const callPricePaisePerMinute = () =>
  positiveInt("CALL_PRICE_PAISE_PER_MINUTE");

/** The monthly price of a VoiceLink number from our own stock when VoiceLink lists no rate for it (no markup added). */
export const voicelinkStockPricePaise = () =>
  positiveInt("VOICELINK_STOCK_PRICE_PAISE");

/** The minutes of credits a workspace needs to start such a call (default 2). */
export const callMinBalanceMinutes = () =>
  positiveInt("CALL_MIN_BALANCE_MINUTES") ?? 2;

/** Our VoiceLink reseller account (numbers for platform-supplied lines); undefined until both are set. */
export function voicelinkReseller() {
  const username = env("VOICELINK_USERNAME");
  const password = env("VOICELINK_PASSWORD");
  return username && password
    ? {
        username,
        password,
        apiUrl:
          address("VOICELINK_API_URL", ["https:"]) ??
          "https://app.voicelink.co.in/api/v1",
      }
    : undefined;
}

/** Connections per second each new VoiceLink client may use, on an unlimited-channel reseller account (default 1). */
export const voicelinkClientCps = () => {
  const value = Number(env("VOICELINK_CLIENT_CPS")?.trim());
  return Number.isInteger(value) && value >= 0 && env("VOICELINK_CLIENT_CPS")
    ? value
    : 1;
};

/** Added to VoiceLink's monthly rate for each number, in paise; 0 when unset. */
export const voicelinkMarkupPaise = () => {
  const value = env("VOICELINK_PRICE_MARKUP_PAISE")?.trim();
  return value && /^\d{1,9}$/.test(value) ? Number(value) : 0;
};

/** True once VOICELINK_PRICE_MARKUP_PAISE is set (0 is a choice; unset would silently sell at cost). */
export const voicelinkMarkupSet = () =>
  /^\d{1,9}$/.test(env("VOICELINK_PRICE_MARKUP_PAISE")?.trim() ?? "");

/** The address a "+ws<id>" tag goes into when a workspace owner's own email is already a VoiceLink user. */
export const voicelinkFallbackEmail = () => {
  const value = env("VOICELINK_FALLBACK_EMAIL")?.trim();
  return value && /^[^@\s+]+@[^@\s]+\.[^@\s]+$/.test(value) ? value : undefined;
};

/** The plan a new VoiceLink client gets (a reseller on an Unlimited plan must say which); rates only for "limited". */
export function voicelinkClientPlan() {
  const number = (name: string, fallback: number) => {
    const value = Number(env(name)?.trim());
    return Number.isFinite(value) && env(name) ? value : fallback;
  };
  return {
    planType:
      env("VOICELINK_CLIENT_PLAN_TYPE") === "limited" ? "limited" : "unlimited",
    pulseSeconds: Math.max(
      1,
      Math.trunc(number("VOICELINK_CLIENT_PULSE_SECONDS", 60)),
    ),
    inboundRate: Math.max(0, number("VOICELINK_CLIENT_INBOUND_RATE", 0)),
    outboundRate: Math.max(0, number("VOICELINK_CLIENT_OUTBOUND_RATE", 0)),
    negativeThreshold: Math.min(
      0,
      number("VOICELINK_CLIENT_NEGATIVE_THRESHOLD", 0),
    ),
  };
}

import { isIP } from "node:net";

import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { z } from "zod";

import {
  integrationCredentials,
  integrationExecutions,
  integrations,
} from "@/db/schema";
import {
  WHATSAPP_LANGUAGE,
  WHATSAPP_TEMPLATE,
} from "@/server/integrations/catalog";
import {
  callEndpoint,
  isPrivateAddress,
  type EndpointResult,
} from "@/server/integrations/http";
import { openSecret } from "@/server/integrations/secrets";
import { type OrgScope, withOrg } from "@/server/tenancy";

// One `send_template` action, four backends. The backend lives in the connection settings (never in model
// input); each adapter turns the same input into that provider's request and its answer into one outcome.
// Every request goes through callEndpoint (SSRF block, no redirects, 10 s, 64 KB). Errors carry fixed messages
// only: provider bodies are never forwarded, so a key echoed back (AiSensy keeps it in the body) can't leak.

// Checked 2026-12: v25.0 is supported until 2028; v26.0 is the newest. One constant to bump.
export const GRAPH_VERSION = "v25.0";
export const WHATSAPP_BACKENDS = [
  "meta",
  "interakt",
  "aisensy",
  "custom",
] as const;
export type WhatsAppBackend = (typeof WHATSAPP_BACKENDS)[number];
export const WHATSAPP_SECRET = /^[\x21-\x7e]{8,4000}$/; // printable, no spaces: safe in a header

const ERRORS = {
  not_configured: "The WhatsApp connection settings are incomplete.",
  credential_unavailable:
    "The WhatsApp key or token isn't available. Reconnect WhatsApp.",
  invalid_credentials:
    "WhatsApp rejected the saved key or token. Reconnect WhatsApp.",
  hourly_cap: "This connection reached its hourly WhatsApp message limit.",
  rate_limited: "WhatsApp is limiting messages right now. Try again shortly.",
  window_closed:
    "WhatsApp only allows this message inside the caller's 24-hour window. Use an approved template.",
  recipient_unreachable:
    "WhatsApp couldn't deliver to that number (not on WhatsApp, or not accepting messages).",
  template_error:
    "The WhatsApp template wasn't accepted: check its name, language and number of values.",
  account_restricted: "The WhatsApp account is restricted by the provider.",
  rejected: "The WhatsApp provider rejected the message.",
  not_sent: "The message could not be sent to the provider.",
  invalid_response:
    "The WhatsApp provider's answer could not be verified, so the message was not repeated.",
  outcome_unknown:
    "The WhatsApp result could not be confirmed. The message was not repeated.",
} as const;
type ErrorCode = keyof typeof ERRORS;

export class WhatsAppError extends Error {
  readonly outcome: "failed" | "unknown";
  readonly outcomeUnknown: boolean;
  constructor(
    readonly code: ErrorCode,
    readonly retryable = false,
    unknown = false,
  ) {
    super(ERRORS[code]);
    this.name = "WhatsAppError";
    this.outcome = unknown ? "unknown" : "failed";
    this.outcomeUnknown = unknown;
  }
}
const unknownError = (code: ErrorCode) => new WhatsAppError(code, false, true);

// ---- settings -------------------------------------------------------------------------------------

const Common = {
  templateName: z.string().trim().regex(WHATSAPP_TEMPLATE),
  languageCode: z.string().trim().regex(WHATSAPP_LANGUAGE),
  optInAttested: z.literal(true),
  maxPerHour: z.number().int().min(1).max(1000),
};
const SettingsSchema = z.discriminatedUnion("backend", [
  z.object({
    backend: z.literal("meta"),
    phoneNumberId: z.string().regex(/^\d{5,30}$/),
    ...Common,
  }),
  z.object({ backend: z.literal("interakt"), ...Common }),
  z.object({ backend: z.literal("aisensy"), ...Common }),
  z.object({
    backend: z.literal("custom"),
    customUrl: z.string().max(500),
    customAuth: z.enum(["bearer", "header", "body"]),
    customAuthName: z.string().max(64).optional(),
    customBody: z.string().max(4000),
    customMessageIdPath: z.string().max(100).optional(),
    ...Common,
  }),
]);
export type WhatsAppSettings = z.infer<typeof SettingsSchema>;

const PLACEHOLDER =
  /^\{\{(to|templateName|languageCode|recipientName|params|secret)\}\}$/;
const FORBIDDEN_HEADERS = new Set([
  "host",
  "content-length",
  "content-type",
  "transfer-encoding",
  "connection",
  "cookie",
]);

/** First problem with a custom backend (or its body template), or undefined. Also used at send time. */
function customProblem(s: Extract<WhatsAppSettings, { backend: "custom" }>) {
  let url: URL;
  try {
    url = new URL(s.customUrl);
  } catch {
    return "Enter a valid https address.";
  }
  if (url.protocol !== "https:") return "Use an https address.";
  if (url.username || url.password)
    return "Leave the username and password out of the address.";
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && isPrivateAddress(host))
    return "That address is private or internal.";
  if (s.customAuth === "header") {
    const name = s.customAuthName?.toLowerCase() ?? "";
    if (!/^[a-z0-9-]{1,64}$/.test(name) || FORBIDDEN_HEADERS.has(name))
      return "Use a header name like X-API-Key.";
  }
  if (
    s.customMessageIdPath &&
    !/^[A-Za-z_]\w*(\.(\w+))*$/.test(s.customMessageIdPath)
  )
    return "Use a path like data.id for the message ID.";
  const tree = parseTemplate(s.customBody);
  if (typeof tree === "string") return tree;
  const seen = new Set<string>();
  const bad = walkTemplate(tree, seen, 0);
  if (bad) return bad;
  if (!seen.has("to")) return "The body must contain {{to}}.";
  if ((s.customAuth === "body") !== seen.has("secret"))
    return s.customAuth === "body"
      ? "The body must contain {{secret}}."
      : "Use {{secret}} only when the key goes in the body.";
  return undefined;
}

function parseTemplate(text: string): Record<string, unknown> | string {
  try {
    const tree: unknown = JSON.parse(text);
    return tree && typeof tree === "object" && !Array.isArray(tree)
      ? (tree as Record<string, unknown>)
      : "The body must be a JSON object.";
  } catch {
    return "The body must be valid JSON.";
  }
}

// Placeholders are whole JSON values only, so no caller text is ever spliced into JSON or a key.
function walkTemplate(
  node: unknown,
  seen: Set<string>,
  depth: number,
): string | undefined {
  if (depth > 6) return "The body is nested too deeply.";
  if (typeof node === "string") {
    if (!/\{\{|\}\}/.test(node)) return undefined;
    const match = PLACEHOLDER.exec(node);
    if (!match) return `Use placeholders as a whole value, like "{{to}}".`;
    seen.add(match[1]!);
    return undefined;
  }
  if (Array.isArray(node))
    return node.map((n) => walkTemplate(n, seen, depth + 1)).find(Boolean);
  if (node && typeof node === "object")
    for (const [key, value] of Object.entries(node)) {
      if (/\{\{|\}\}/.test(key)) return "Placeholders can't be used in keys.";
      const bad = walkTemplate(value, seen, depth + 1);
      if (bad) return bad;
    }
  return undefined;
}

/** The first problem with a settings object, or undefined when it is complete and safe to send with. */
export function whatsappSettingsProblem(settings: unknown): string | undefined {
  const parsed = SettingsSchema.safeParse(settings);
  if (!parsed.success) return "The WhatsApp setup is incomplete.";
  return parsed.data.backend === "custom"
    ? customProblem(parsed.data)
    : undefined;
}
export const whatsappSettingsAreValid = (settings: unknown) =>
  whatsappSettingsProblem(settings) === undefined;

// ---- requests -------------------------------------------------------------------------------------

export type WhatsAppInput = {
  to: string;
  templateName: string;
  languageCode: string;
  bodyParams: string[];
  recipientName?: string;
};
type Req = {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
};

// Country calling codes (they are prefix-free), for Interakt, which wants the code and number apart.
const CALLING_CODES = new Set(
  [
    "1 7 20 27 30 31 32 33 34 36 39 40 41 43 44 45 46 47 48 49 51 52 53 54 55 56 57 58 60 61 62 63 64 65 66 81 82 84 86 90 91 92 93 94 95 98",
    "211 212 213 216 218 290 291 297 298 299 420 421 423 670 672 673 674 675 676 677 678 679 680 681 682 683 685 686 687 688 689 690 691 692 850 852 853 855 856 880 886 992 993 994 995 996 998",
    ...[
      [220, 258],
      [260, 269],
      [350, 359],
      [370, 389],
      [500, 509],
      [590, 599],
      [960, 977],
    ].map(([from, to]) =>
      Array.from({ length: to! - from! + 1 }, (_, i) => from! + i).join(" "),
    ),
  ]
    .join(" ")
    .split(" "),
);
// shortcut: no libphonenumber, so a number whose calling code isn't in this list is refused for Interakt.
function splitNumber(e164: string) {
  const digits = e164.slice(1);
  for (const length of [1, 2, 3]) {
    const code = digits.slice(0, length);
    if (CALLING_CODES.has(code) && digits.length > length)
      return { countryCode: `+${code}`, phoneNumber: digits.slice(length) };
  }
  return undefined;
}

// Meta rejects newlines, tabs and runs of 4+ spaces inside a body value.
const metaText = (value: string) =>
  value.replace(/[\r\n\t]+/g, " ").replace(/ {4,}/g, "   ");

function build(s: WhatsAppSettings, input: WhatsAppInput, secret: string): Req {
  const { to, templateName, languageCode, bodyParams, recipientName } = input;
  if (s.backend === "meta")
    return {
      url: `https://graph.facebook.com/${GRAPH_VERSION}/${s.phoneNumberId}/messages`,
      headers: { authorization: `Bearer ${secret}` },
      body: {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to,
        type: "template",
        template: {
          name: templateName,
          language: { code: languageCode },
          ...(bodyParams.length
            ? {
                components: [
                  {
                    type: "body",
                    parameters: bodyParams.map((text) => ({
                      type: "text",
                      text: metaText(text),
                    })),
                  },
                ],
              }
            : {}),
        },
      },
    };
  if (s.backend === "interakt") {
    const split = splitNumber(to);
    if (!split) throw new WhatsAppError("recipient_unreachable");
    return {
      url: "https://api.interakt.ai/v1/public/message/",
      headers: { authorization: `Basic ${secret}` },
      body: {
        ...split,
        type: "Template",
        template: { name: templateName, languageCode, bodyValues: bodyParams },
      },
    };
  }
  if (s.backend === "aisensy")
    return {
      url: "https://backend.aisensy.com/campaign/t1/api/v2",
      headers: {},
      body: {
        apiKey: secret,
        campaignName: templateName,
        destination: to.slice(1),
        userName: recipientName ?? "Customer",
        templateParams: bodyParams,
      },
    };
  // custom: re-validated here so tampered settings can't send; the tree is substituted, never spliced.
  if (customProblem(s)) throw new WhatsAppError("not_configured");
  const values: Record<string, unknown> = {
    to,
    templateName,
    languageCode,
    recipientName: recipientName ?? "",
    params: bodyParams,
    secret,
  };
  const fill = (node: unknown): unknown => {
    if (typeof node === "string") {
      const name = PLACEHOLDER.exec(node)?.[1];
      return name ? values[name] : node;
    }
    if (Array.isArray(node)) return node.map(fill);
    if (node && typeof node === "object")
      return Object.fromEntries(
        Object.entries(node).map(([k, v]) => [k, fill(v)]),
      );
    return node;
  };
  const headers: Record<string, string> =
    s.customAuth === "bearer"
      ? { authorization: `Bearer ${secret}` }
      : s.customAuth === "header"
        ? { [s.customAuthName!.toLowerCase()]: secret }
        : {};
  return {
    url: s.customUrl,
    headers,
    body: fill(parseTemplate(s.customBody)) as Record<string, unknown>,
  };
}

// ---- answers --------------------------------------------------------------------------------------

const MetaAnswer = z.object({
  messages: z.array(z.object({ id: z.string().min(1) })).min(1),
});
const META_CODES: Record<number, ErrorCode> = {
  190: "invalid_credentials",
  130429: "rate_limited",
  131056: "rate_limited",
  80007: "rate_limited",
  131047: "window_closed",
  131026: "recipient_unreachable",
  131049: "recipient_unreachable",
  133010: "recipient_unreachable",
  132000: "template_error",
  132001: "template_error",
  132005: "template_error",
  132007: "template_error",
  132012: "template_error",
  132015: "template_error",
  132016: "template_error",
  368: "account_restricted",
  131048: "account_restricted",
};
// Messages callEndpoint returns when it never contacted the provider.
const NEVER_SENT =
  /private or internal|valid web address|http or https|couldn't be found|refused the connection/;

const object = (value: unknown) =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};

function readPath(body: unknown, path: string) {
  let node = body;
  for (const part of path.split(".")) node = object(node)[part];
  return typeof node === "string" || typeof node === "number"
    ? String(node)
    : null;
}

/** The provider's message id (or null) for an accepted message; throws a classified error otherwise. */
function interpret(
  s: WhatsAppSettings,
  result: EndpointResult,
  secret: string,
): string | null {
  if (result.ok) {
    let id: string | null = null;
    if (s.backend === "meta") {
      const parsed = MetaAnswer.safeParse(result.body);
      if (!parsed.success) throw unknownError("invalid_response");
      id = parsed.data.messages[0]!.id;
    } else if (s.backend === "interakt") {
      const body = object(result.body);
      if (body.result === false) throw new WhatsAppError("rejected");
      id = typeof body.id === "string" ? body.id : null;
    } else if (s.backend === "aisensy") {
      // shortcut: AiSensy documents no success body or error format; only an explicit failure flag is trusted.
      const body = object(result.body);
      if (body.success === false) throw new WhatsAppError("rejected");
    } else {
      id = s.customMessageIdPath
        ? readPath(result.body, s.customMessageIdPath)
        : null;
    }
    return id && /^[\w.:=+/-]{1,200}$/.test(id) && !id.includes(secret)
      ? id
      : null;
  }
  const status = result.status;
  if (!status)
    throw NEVER_SENT.test(result.error ?? "")
      ? new WhatsAppError("not_sent")
      : unknownError("outcome_unknown");
  if (s.backend === "meta") {
    const code = object(object(result.body).error).code;
    const known = typeof code === "number" ? META_CODES[code] : undefined;
    if (known) throw new WhatsAppError(known, known === "rate_limited");
  }
  if (status === 401 || status === 403)
    throw new WhatsAppError("invalid_credentials");
  if (status === 429) throw new WhatsAppError("rate_limited", true);
  if (status === 408 || status >= 500) throw unknownError("outcome_unknown");
  throw new WhatsAppError("rejected");
}

// ---- send -----------------------------------------------------------------------------------------

/** Sends one template message. Timeout/5xx/unverifiable answers are `outcome: "unknown"` and never retried. */
export async function sendWhatsAppTemplate(
  scope: OrgScope,
  integrationId: string,
  input: WhatsAppInput,
) {
  const { connection, credential, sent } = await withOrg(
    scope.organizationId,
    async (tx) => {
      const [connection] = await tx
        .select()
        .from(integrations)
        .where(eq(integrations.id, integrationId));
      const [credential] = await tx
        .select()
        .from(integrationCredentials)
        .where(eq(integrationCredentials.integrationId, integrationId));
      const [{ n } = { n: 0 }] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(integrationExecutions)
        .where(
          and(
            eq(integrationExecutions.integrationId, integrationId),
            gte(
              integrationExecutions.startedAt,
              new Date(Date.now() - 3_600_000),
            ),
            inArray(integrationExecutions.status, [
              "in_progress",
              "success",
              "unknown",
            ]),
          ),
        );
      return { connection, credential, sent: n };
    },
  );
  if (!connection || connection.provider !== "whatsapp")
    throw new WhatsAppError("not_configured");
  const settings = SettingsSchema.safeParse(connection.connectionSettings);
  if (
    !settings.success ||
    !whatsappSettingsAreValid(connection.connectionSettings)
  )
    throw new WhatsAppError("not_configured");
  const s = settings.data;
  if (
    credential?.credentialKind !== "static_token" ||
    credential.credentialState !== "ready"
  )
    throw new WhatsAppError("credential_unavailable");
  const secret = openSecret(credential.secret, integrationId);
  if (!secret) throw new WhatsAppError("credential_unavailable");
  if (sent > s.maxPerHour) throw new WhatsAppError("hourly_cap"); // this attempt's own row is counted

  const request = build(s, input, secret);
  let result: EndpointResult;
  try {
    result = await callEndpoint({
      method: "POST",
      url: request.url,
      headers: request.headers,
      input: request.body,
    });
  } catch {
    throw new WhatsAppError("not_sent");
  }
  try {
    const messageId = interpret(s, result, secret);
    return { kind: "whatsapp_message" as const, messageId, to: input.to };
  } catch (error) {
    if (error instanceof WhatsAppError && error.code === "invalid_credentials")
      await withOrg(scope.organizationId, (tx) =>
        tx
          .update(integrationCredentials)
          .set({ credentialState: "invalid", updatedAt: new Date() })
          .where(eq(integrationCredentials.integrationId, integrationId)),
      );
    throw error;
  }
}

// ---- setup check ----------------------------------------------------------------------------------

/** Asks Meta whether the token can see the phone number (read-only). Never returns the token or provider text. */
export async function verifyMetaNumber(
  token: string,
  phoneNumberId: string,
): Promise<{ name: string } | { error: string }> {
  const result = await callEndpoint({
    method: "GET",
    url: `https://graph.facebook.com/${GRAPH_VERSION}/${phoneNumberId}`,
    headers: { authorization: `Bearer ${token}` },
    input: { fields: "display_phone_number,verified_name" },
  });
  if (!result.ok)
    return {
      error:
        result.status === 401 ||
        result.status === 403 ||
        object(object(result.body).error).code === 190
          ? "Meta rejected that token. Check it and its permissions."
          : "Meta couldn't confirm that Phone Number ID with this token.",
    };
  const body = object(result.body);
  const name = [body.verified_name, body.display_phone_number].find(
    (v): v is string => typeof v === "string" && v.length > 0,
  );
  return { name: (name ?? "WhatsApp number").slice(0, 100) };
}

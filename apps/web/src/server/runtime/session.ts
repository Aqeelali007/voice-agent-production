import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

import { z } from "zod";

import { env } from "@/env";
import { getAgent } from "@/server/agents/agents";
import type { OrgScope } from "@/server/tenancy";

// A runtime session token says which workspace, user, agent and version one call may use. The dashboard
// signs it (HMAC-SHA256 with RUNTIME_SECRET, shared with the voice runtime); the runtime checks it when
// the call connects and sends it with every /api/runtime request, where it's checked again and becomes
// the request's organization scope. Nothing else lets the runtime read tenant data.

const SESSION_MINUTES = 60;

const Session = z.strictObject({
  sid: z.uuid(),
  org: z.uuid(),
  user: z.uuid(),
  agent: z.uuid(),
  version: z.uuid(),
  exp: z.number(), // seconds since the epoch
});
export type Session = z.infer<typeof Session>;

function secret() {
  const value = env("RUNTIME_SECRET");
  return value && value.length >= 32 ? value : undefined;
}

export const runtimeConfigured = () => secret() !== undefined;

export const RUNTIME_HELP =
  "Talking to agents needs RUNTIME_SECRET in the repo's .env (32+ random characters, shared with the voice " +
  "runtime), for example from node -e \"console.log(require('crypto').randomBytes(32).toString('hex'))\". " +
  "Restart the dashboard and the runtime after adding it.";

const sign = (payload: string, key: string) =>
  createHmac("sha256", key).update(payload).digest("base64url");

export function createSessionToken(session: Session) {
  const key = secret();
  if (!key) throw new Error(RUNTIME_HELP);
  const payload = Buffer.from(JSON.stringify(session)).toString("base64url");
  return `${payload}.${sign(payload, key)}`;
}

/** The session, if the token is ours, unchanged and not expired. */
export function readSessionToken(token: string | null | undefined) {
  const key = secret();
  const [payload, signature, ...rest] = (token ?? "").split(".");
  if (!key || !payload || !signature || rest.length) return undefined;
  const expected = Buffer.from(sign(payload, key));
  const given = Buffer.from(signature);
  if (given.length !== expected.length || !timingSafeEqual(given, expected))
    return undefined;
  let parsed;
  try {
    parsed = Session.safeParse(
      JSON.parse(Buffer.from(payload, "base64url").toString("utf8")),
    );
  } catch {
    return undefined;
  }
  if (!parsed.success || parsed.data.exp * 1000 < Date.now()) return undefined;
  return parsed.data;
}

/** The organization scope a runtime request acts in. */
export const scopeOf = (session: Session): OrgScope => ({
  userId: session.user,
  organizationId: session.org,
  role: "runtime",
});

const runtimeUrl = () => env("RUNTIME_URL") ?? "http://localhost:7860";

const versionToken = (
  scope: OrgScope,
  agent: string,
  version: string,
  minutes: number,
) =>
  createSessionToken({
    sid: randomUUID(),
    org: scope.organizationId,
    user: scope.userId,
    agent,
    version,
    exp: Math.floor(Date.now() / 1000) + minutes * 60,
  });

/** A test call with the agent's current draft, for the signed-in user's test console. */
export async function startTestSession(scope: OrgScope, agentId: string) {
  if (!runtimeConfigured()) return { error: RUNTIME_HELP };
  const found = await getAgent(scope, agentId);
  if (!found?.spec || !found.agent.draftVersionId)
    return { error: "Generate the agent with the builder first." };
  const token = versionToken(
    scope,
    agentId,
    found.agent.draftVersionId,
    SESSION_MINUTES,
  );
  return { token, runtimeUrl: runtimeUrl() };
}

/**
 * Why the voice runtime can't take calls on this version right now, or undefined when it can: its
 * GET /health with a one-minute token for the version (services/voice/voice/health.py).
 */
export async function runtimeProblem(
  scope: OrgScope,
  agentId: string,
  versionId: string,
): Promise<string | undefined> {
  if (!runtimeConfigured()) return RUNTIME_HELP;
  const token = versionToken(scope, agentId, versionId, 1);
  const response = await fetch(`${runtimeUrl()}/health`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(20_000), // the runtime gives the dashboard 15 s
  }).catch(() => undefined);
  if (!response)
    return `The voice runtime at ${runtimeUrl()} can't be reached. Is it running?`;
  if (response.ok) return undefined;
  const body = z
    .object({ detail: z.string() })
    .safeParse(await response.json().catch(() => undefined));
  return body.success
    ? body.data.detail
    : `The voice runtime answered ${response.status}.`;
}

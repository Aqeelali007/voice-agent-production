import { and, asc, eq, isNull, lt, ne, or, sql } from "drizzle-orm";
import { z } from "zod";

import { db } from "@/db";
import {
  agents,
  agentVersions,
  members,
  phoneNumbers,
  telephonyAccounts,
  telephonyCredentials,
  telephonyNonces,
} from "@/db/schema";
import { publicBaseUrl, runtimePublicWsUrl } from "@/env";
import { audit } from "@/server/agents/agents";
import {
  CREDENTIALS_HELP,
  credentialsConfigured,
  openSecret,
  sealSecret,
} from "@/server/integrations/secrets";
import { runtimeConfigured } from "@/server/runtime/session";
import {
  ANSWER_PATH,
  HANGUP_PATH,
  maskCaller,
  toE164,
  vobizOwnsNumber,
} from "@/server/telephony/vobiz";
import { type OrgScope, type Tx, withOrg } from "@/server/tenancy";
import { canManage } from "@/server/workspace";

// A workspace's phone line (SPEC: telephony stage T1): its own Vobiz account, its numbers, and which agent answers
// each. The account's auth token is encrypted (CREDENTIALS_KEY, bound to the account's id), used only to check
// Vobiz's signatures, and never returned, listed, logged or audited.

const MANAGERS_ONLY = {
  error: "Only the workspace's owners and admins can change the phone line.",
};
// A platform-supplied line's sub-account and numbers are ours to look after: they're released, never just dropped.
const MANAGED = {
  error:
    "This workspace's phone line comes from us. Release its numbers instead.",
};

/** What the deployment still needs before Vobiz can reach us, in words; undefined when nothing. */
export function telephonyProblem() {
  const missing = [
    !publicBaseUrl() &&
      "PUBLIC_BASE_URL (the dashboard's public https address, e.g. https://app.example.com)",
    !runtimePublicWsUrl() &&
      "RUNTIME_PUBLIC_URL (the voice runtime's public https or wss address)",
    !runtimeConfigured() && "RUNTIME_SECRET",
    !credentialsConfigured() && "CREDENTIALS_KEY",
  ].filter(Boolean);
  return missing.length
    ? `The phone line isn't set up yet. Add ${missing.join(", ")} to the repo's .env, then restart the dashboard and the runtime.`
    : undefined;
}

/** The addresses to paste into the Vobiz Application, once PUBLIC_BASE_URL is set. */
export function vobizUrls() {
  const base = publicBaseUrl();
  return base
    ? { answer: `${base}${ANSWER_PATH}`, hangup: `${base}${HANGUP_PATH}` }
    : undefined;
}

export const ROUTING_HELP =
  "Incoming calls can't be routed yet: the database function route_phone_number must belong to a role that " +
  "bypasses row-level security. Once, as the database superuser, run infra/postgres/route-phone-number.sql " +
  "from the repo's root: docker compose exec -T db psql -U postgres -d voice_agents -f - " +
  "< infra/postgres/route-phone-number.sql";

/** True when the routing function can see phone numbers: its owner bypasses row-level security. */
export async function routingReady() {
  const result = await db.execute<{ ready: boolean }>(sql`
    select r.rolsuper or r.rolbypassrls as ready
    from pg_proc p join pg_roles r on r.oid = p.proowner
    where p.proname = 'route_phone_number'`);
  return result.rows[0]?.ready === true;
}

/**
 * The workspace, number row and agent a dialed number routes to: before the workspace is known, through the one
 * narrow database function, never by reading the tables without a scope.
 */
export async function routeNumber(e164: string) {
  const result = await db.execute<{
    organization_id: string;
    phone_number_id: string;
    agent_id: string | null;
  }>(sql`select * from route_phone_number(${e164})`);
  return result.rows.at(0);
}

/**
 * The workspace's Vobiz account with its decrypted token, for checking signatures and calling Vobiz's REST API;
 * undefined without one.
 */
export async function vobizAccount(organizationId: string) {
  const [row] = await withOrg(organizationId, (tx) =>
    tx
      .select({
        id: telephonyAccounts.id,
        authId: telephonyAccounts.authId,
        managed: telephonyAccounts.managed,
        connectedBy: telephonyAccounts.connectedBy,
        sealed: telephonyCredentials.secret,
      })
      .from(telephonyAccounts)
      .innerJoin(
        telephonyCredentials,
        eq(telephonyCredentials.accountId, telephonyAccounts.id),
      )
      .where(eq(telephonyAccounts.provider, "vobiz")),
  );
  const token = row && openSecret(row.sealed, row.id);
  return token
    ? {
        authId: row.authId,
        managed: row.managed,
        connectedBy: row.connectedBy,
        token,
      }
    : undefined;
}

/** A managed number answers only while it's set up and its rent is paid; numbers on the workspace's own account always. */
export const numberLive = (
  n: { managed: boolean; status: string; paidThrough: Date | null },
  now = new Date(),
) =>
  !n.managed ||
  (n.status === "active" && n.paidThrough !== null && n.paidThrough > now);

const NONCE_MINUTES = 10; // Vobiz suggests keeping seen nonces "for a short window (e.g. 5 minutes)"

/**
 * True the first time the workspace sees this callback's signature nonces (V3 and V2; both are kept, so a replay
 * can't switch versions), false for a replay. Vobiz signs a random per-request nonce, not the body or a time, so
 * this is the only freshness check (https://www.vobiz.ai/docs/concepts/validating-callbacks). Old ones are purged.
 */
export async function freshNonce(organizationId: string, headers: Headers) {
  const nonces = (["v3", "v2"] as const)
    .map((v) => {
      const nonce = headers.get(`x-vobiz-signature-${v}-nonce`);
      return nonce && `${v}:${nonce.slice(0, 64)}`;
    })
    .filter((n): n is string => Boolean(n));
  if (nonces.length === 0) return false;
  return withOrg(organizationId, async (tx) => {
    await tx
      .delete(telephonyNonces)
      .where(
        lt(
          telephonyNonces.createdAt,
          sql`now() - make_interval(mins => ${NONCE_MINUTES})`,
        ),
      );
    const added = await tx
      .insert(telephonyNonces)
      .values(nonces.map((nonce) => ({ organizationId, nonce })))
      .onConflictDoNothing()
      .returning({ nonce: telephonyNonces.nonce });
    return added.length === nonces.length;
  });
}

/** The workspace's phone line for Phone numbers (/numbers): the account (never its token) and the numbers. */
export function getPhoneLine(scope: OrgScope) {
  return withOrg(scope.organizationId, async (tx) => {
    const account = await tx
      .select({
        authId: telephonyAccounts.authId,
        managed: telephonyAccounts.managed,
        kycStatus: telephonyAccounts.kycStatus,
        updatedAt: telephonyAccounts.updatedAt,
      })
      .from(telephonyAccounts)
      .where(eq(telephonyAccounts.provider, "vobiz"))
      .then((rows) => rows.at(0) ?? null);
    const numbers = await tx
      .select({
        id: phoneNumbers.id,
        number: phoneNumbers.number,
        agentId: phoneNumbers.agentId,
        agent: agents.name,
        managed: phoneNumbers.managed,
        status: phoneNumbers.status,
        monthlyPaise: phoneNumbers.monthlyPaise,
        paidThrough: phoneNumbers.paidThrough,
      })
      .from(phoneNumbers)
      .leftJoin(agents, eq(agents.id, phoneNumbers.agentId))
      .where(eq(phoneNumbers.provider, "vobiz")) // VoiceLink's have their own card (getVoicelinkLine)
      .orderBy(asc(phoneNumbers.number));
    return { account, numbers };
  });
}

const AccountInput = z.strictObject({
  authId: z
    .string()
    .trim()
    .regex(
      /^[A-Za-z0-9_-]{4,64}$/,
      "Paste the Auth ID from the Vobiz console.",
    ),
  authToken: z.string().trim().max(256).optional(), // empty: keep the saved one
});

/** Connects the workspace's Vobiz account, or replaces its details; a new token replaces the saved one. */
export async function connectVobiz(
  scope: OrgScope,
  input: unknown,
): Promise<{ error?: string }> {
  if (!canManage(scope)) return MANAGERS_ONLY;
  const parsed = AccountInput.safeParse(input);
  if (!parsed.success)
    return { error: parsed.error.issues[0]?.message ?? "Check the fields." };
  const { authId } = parsed.data;
  const token = parsed.data.authToken || undefined;
  if (token && !credentialsConfigured()) return { error: CREDENTIALS_HELP };

  return withOrg(scope.organizationId, async (tx) => {
    const [existing] = await tx
      .select({
        id: telephonyAccounts.id,
        authId: telephonyAccounts.authId,
        managed: telephonyAccounts.managed,
      })
      .from(telephonyAccounts)
      .where(eq(telephonyAccounts.provider, "vobiz"));
    if (existing?.managed) return MANAGED;
    if (!token && existing?.authId !== authId)
      return { error: "Paste the Auth Token from the Vobiz console too." };

    const [account] = existing
      ? await tx
          .update(telephonyAccounts)
          .set({ authId, connectedBy: scope.userId, updatedAt: new Date() })
          .where(eq(telephonyAccounts.id, existing.id))
          .returning({ id: telephonyAccounts.id })
      : await tx
          .insert(telephonyAccounts)
          .values({
            organizationId: scope.organizationId,
            provider: "vobiz",
            authId,
            connectedBy: scope.userId,
          })
          .returning({ id: telephonyAccounts.id });
    if (token) {
      const sealed = {
        secret: sealSecret(token, account!.id),
        updatedAt: new Date(),
      };
      await tx
        .insert(telephonyCredentials)
        .values({
          accountId: account!.id,
          organizationId: scope.organizationId,
          ...sealed,
        })
        .onConflictDoUpdate({
          target: telephonyCredentials.accountId,
          set: sealed,
        });
    }
    await audit(
      tx,
      scope,
      "telephony.connected",
      account!.id,
      { provider: "vobiz", secretChanged: Boolean(token) }, // never the token
      "workspace",
    );
    return {};
  });
}

/** Disconnects the Vobiz account: its token and numbers go with it, so no call reaches the workspace. */
export async function disconnectVobiz(
  scope: OrgScope,
): Promise<{ error?: string }> {
  if (!canManage(scope)) return MANAGERS_ONLY;
  return withOrg(scope.organizationId, async (tx) => {
    // A line from us goes only while it has no numbers (e.g. KYC never finished), so the workspace can bring its
    // own; the Vobiz sub-account stays on our parent account.
    const [row] = await tx
      .delete(telephonyAccounts)
      .where(
        and(
          eq(telephonyAccounts.provider, "vobiz"),
          or(
            eq(telephonyAccounts.managed, false),
            sql`not exists (select 1 from ${phoneNumbers} where ${phoneNumbers.accountId} = ${telephonyAccounts.id})`,
          ),
        ),
      )
      .returning({
        id: telephonyAccounts.id,
        managed: telephonyAccounts.managed,
      });
    if (!row) {
      const [left] = await tx
        .select({ managed: telephonyAccounts.managed })
        .from(telephonyAccounts);
      return left?.managed
        ? MANAGED
        : { error: "No Vobiz account is connected." };
    }
    await audit(
      tx,
      scope,
      "telephony.disconnected",
      row.id,
      { provider: "vobiz", managed: row.managed },
      "workspace",
    );
    return {};
  });
}

/**
 * Adds one of the account's numbers, once Vobiz confirms the connected account owns it (its numbers API); a number
 * can belong to one workspace only. Whether another workspace has it is never said.
 */
export async function addPhoneNumber(
  scope: OrgScope,
  raw: unknown,
): Promise<{ error?: string }> {
  if (!canManage(scope)) return MANAGERS_ONLY;
  const number = toE164(typeof raw === "string" ? raw : undefined);
  if (!number)
    return {
      error: "Type the number with its country code, like +91 80 4812 3456.",
    };
  const vobiz = await vobizAccount(scope.organizationId);
  if (!vobiz) return { error: "Connect the Vobiz account first." };
  if (vobiz.managed) return MANAGED;
  const owned = await vobizOwnsNumber(vobiz, number);
  if (owned === undefined)
    return {
      error:
        "Vobiz couldn't be reached to confirm the number is on the account. Try again in a minute.",
    };
  if (!owned)
    return { error: "This number isn't on the connected Vobiz account." };
  return withOrg(scope.organizationId, async (tx) => {
    const [account] = await tx
      .select({ id: telephonyAccounts.id, managed: telephonyAccounts.managed })
      .from(telephonyAccounts)
      .where(eq(telephonyAccounts.provider, "vobiz"));
    if (!account) return { error: "Connect the Vobiz account first." };
    if (account.managed) return MANAGED;
    const [row] = await tx
      .insert(phoneNumbers)
      .values({
        organizationId: scope.organizationId,
        accountId: account.id,
        number,
      })
      .onConflictDoNothing()
      .returning({ id: phoneNumbers.id });
    if (!row) return { error: NUMBER_TAKEN };
    await audit(
      tx,
      scope,
      "telephony.number_added",
      row.id,
      { number },
      "workspace",
    );
    return {};
  });
}

// The same words whether this workspace or another has the number: nobody learns which numbers others serve.
const NUMBER_TAKEN =
  "This number can't be added: it's already in use on the phone line.";

export async function removePhoneNumber(
  scope: OrgScope,
  id: string,
): Promise<{ error?: string }> {
  if (!canManage(scope)) return MANAGERS_ONLY;
  return withOrg(scope.organizationId, async (tx) => {
    const [row] = await tx
      .delete(phoneNumbers)
      .where(
        and(
          eq(phoneNumbers.id, id),
          eq(phoneNumbers.managed, false),
          // a VoiceLink number the platform assigned isn't the workspace's to remove
          eq(phoneNumbers.provider, "vobiz"),
        ),
      )
      .returning({ number: phoneNumbers.number });
    if (!row) return { error: "This number isn't in this workspace." };
    await audit(
      tx,
      scope,
      "telephony.number_removed",
      id,
      { number: row.number },
      "workspace",
    );
    return {};
  });
}

/**
 * The agent's number, the workspace's numbers it could answer on, and who its version in use hands calls to
 * (`transfersTo`: the hand-off number's last 4 digits; null when it doesn't hand calls to a person), so whoever puts
 * it on a number sees what will be dialled.
 */
export function agentPhoneNumbers(scope: OrgScope, agentId: string) {
  return withOrg(scope.organizationId, async (tx) => {
    const numbers = await tx
      .select({
        id: phoneNumbers.id,
        number: phoneNumbers.number,
        agentId: phoneNumbers.agentId,
        agent: agents.name,
        provider: phoneNumbers.provider,
      })
      .from(phoneNumbers)
      .leftJoin(agents, eq(agents.id, phoneNumbers.agentId))
      .orderBy(asc(phoneNumbers.number));
    const [inUse] = await tx
      .select({ version: agentVersions.number, spec: agentVersions.spec })
      .from(agents)
      .innerJoin(agentVersions, eq(agentVersions.id, agents.deployedVersionId))
      .where(eq(agents.id, agentId));
    const handoff = inUse?.spec?.handoff;
    const [line] = await tx
      .select({ managed: telephonyAccounts.managed })
      .from(telephonyAccounts)
      .where(eq(telephonyAccounts.provider, "vobiz"));
    const assigned = numbers.find((n) => n.agentId === agentId) ?? null;
    return {
      assigned,
      numbers,
      // its calls are paid from credits: the number's own line (VoiceLink numbers always are)
      managed: assigned?.provider === "voicelink" || line?.managed === true,
      inUse: inUse
        ? {
            version: inUse.version,
            transfersTo: handoff?.enabled
              ? (maskCaller(handoff.destination) ??
                "an address that isn't a phone number")
              : null,
          }
        : null,
    };
  });
}

/** Whether the version was approved by someone who is an owner or admin of the workspace now (a deleted one isn't). */
async function approvedByManager(
  tx: Tx,
  organizationId: string,
  approvedBy: string | null,
) {
  if (!approvedBy) return false;
  const [member] = await tx // in the transaction: members has no row-level security
    .select({ role: members.role })
    .from(members)
    .where(
      and(
        eq(members.organizationId, organizationId),
        eq(members.userId, approvedBy),
      ),
    );
  return member?.role === "owner" || member?.role === "admin";
}

const ANOTHER_AGENT = {
  error: "Another agent answers this number. Take it off that agent first.",
};

/**
 * Puts the agent on a number (null: takes it off its number). A number serves one agent and an agent answers on
 * one number, so this replaces the agent's earlier number; a number another agent answers is refused, also when
 * two people pick it at once. Owners and admins only: an agent with a number places and transfers real calls.
 */
export async function assignPhoneNumber(
  scope: OrgScope,
  agentId: string,
  numberId: string | null,
): Promise<{ error?: string }> {
  if (!canManage(scope)) return MANAGERS_ONLY;
  try {
    return await assignNumber(scope, agentId, numberId);
  } catch (error) {
    // phone_numbers_agent_unique: another assignment to this agent won the race
    const failed = error as { code?: string; cause?: { code?: string } };
    if (failed.code === "23505" || failed.cause?.code === "23505")
      return ANOTHER_AGENT;
    throw error;
  }
}

function assignNumber(
  scope: OrgScope,
  agentId: string,
  numberId: string | null,
): Promise<{ error?: string }> {
  return withOrg(scope.organizationId, async (tx) => {
    const [agent] = await tx
      .select({ id: agents.id, versionId: agents.deployedVersionId })
      .from(agents)
      .where(and(eq(agents.id, agentId), ne(agents.status, "ARCHIVED")))
      .for("update"); // approval locks the agent too, so the two can't cross
    if (!agent) return { error: "This agent doesn't exist." };
    let number: { number: string; agentId: string | null } | undefined;
    if (numberId && agent.versionId) {
      // On a number, its hand-off number is dialled on the workspace's Vobiz account: the version in use must be
      // one an owner or admin approved.
      const [inUse] = await tx
        .select({
          approvedBy: agentVersions.approvedBy,
          version: agentVersions.number,
        })
        .from(agentVersions)
        .where(eq(agentVersions.id, agent.versionId));
      if (
        inUse &&
        !(await approvedByManager(tx, scope.organizationId, inUse.approvedBy))
      )
        return {
          error:
            `Version ${inUse.version}, in use, was approved by someone who isn't an owner or admin of this workspace. ` +
            "Check its hand-off number and approve a version yourself before putting the agent on a number.",
        };
    }
    if (numberId) {
      [number] = await tx
        .select({ number: phoneNumbers.number, agentId: phoneNumbers.agentId })
        .from(phoneNumbers)
        .where(eq(phoneNumbers.id, numberId));
      if (!number) return { error: "This number isn't in this workspace." };
      if (number.agentId && number.agentId !== agentId) return ANOTHER_AGENT;
    }
    await tx
      .update(phoneNumbers)
      .set({ agentId: null })
      .where(
        numberId
          ? and(
              eq(phoneNumbers.agentId, agentId),
              ne(phoneNumbers.id, numberId),
            )
          : eq(phoneNumbers.agentId, agentId),
      );
    if (numberId) {
      // Only while no other agent has it: of two people picking it at once, the second is refused.
      const [taken] = await tx
        .update(phoneNumbers)
        .set({ agentId })
        .where(
          and(
            eq(phoneNumbers.id, numberId),
            or(isNull(phoneNumbers.agentId), eq(phoneNumbers.agentId, agentId)),
          ),
        )
        .returning({ id: phoneNumbers.id });
      if (!taken) return ANOTHER_AGENT;
    }
    await audit(
      tx,
      scope,
      number ? "agent.phone_number_assigned" : "agent.phone_number_removed",
      agentId,
      number ? { number: number.number } : {},
    );
    return {};
  });
}

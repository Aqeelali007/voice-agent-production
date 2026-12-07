import { AgentSpec, validateWorkflow } from "@voice/agent-config";
import { and, asc, desc, eq, ne, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { cache } from "react";

import { listProblems } from "@/lib/flow/problems";
import {
  agents,
  agentVersions,
  auditLogs,
  calls,
  phoneNumbers,
  users,
} from "@/db/schema";
import {
  type AgentEvent,
  type AgentStatus,
  blockedReason,
  nextStatus,
  STATUS_INFO,
} from "@/server/agents/lifecycle";
import { type OrgScope, type Tx, withOrg } from "@/server/tenancy";
import { canManage } from "@/server/workspace";
import { LANGUAGE_NAMES } from "@/lib/format";
import { SARVAM_VOICES } from "@/server/voice-library/sarvam";

// Agents and their versions, always inside the caller's organization (withOrg + row-level security).
// Pages and server actions get the scope from requireOrg(); nothing here trusts ids from the client
// beyond looking them up inside that scope.

const SARVAM_LABELS = new Map(SARVAM_VOICES.map((v) => [v.voiceId, v.label]));

export type AgentSummary = {
  id: string;
  name: string;
  type: string | null;
  description: string | null;
  status: AgentStatus;
  statusReason: string | null;
  voice: string | null; // a readable voice name, once one is chosen
  languages: string[];
  createdAt: Date;
  calls: number;
  lastCallAt: Date | null;
};

const draft = alias(agentVersions, "draft");
const deployed = alias(agentVersions, "deployed");

/** A spec's voice and languages in words. */
export function describeSpec(spec: AgentSpec | null) {
  if (!spec) return { voice: null, languages: [] };
  const { provider, voice_id } = spec.voice;
  return {
    voice:
      provider === "sarvam"
        ? (SARVAM_LABELS.get(voice_id) ?? voice_id)
        : "Cartesia voice",
    languages: [spec.languages.primary, ...spec.languages.secondary].map(
      (l) => LANGUAGE_NAMES[l],
    ),
  };
}

/** The workspace's agents, newest first, without deleted (archived) ones. */
export function listAgents(scope: OrgScope): Promise<AgentSummary[]> {
  return withOrg(scope.organizationId, async (tx) => {
    const rows = await tx
      .select({
        id: agents.id,
        name: agents.name,
        type: agents.type,
        description: agents.description,
        status: agents.status,
        statusReason: agents.statusReason,
        createdAt: agents.createdAt,
        // Fully qualified: inside a select field Drizzle would print a bare column name.
        calls: sql<number>`(select count(*)::int from calls c where c.agent_id = agents.id)`,
        lastCallAt:
          sql<Date | null>`(select max(c.started_at) from calls c where c.agent_id = agents.id)`.mapWith(
            calls.startedAt,
          ),
        draftSpec: draft.spec,
        deployedSpec: deployed.spec,
      })
      .from(agents)
      .leftJoin(draft, eq(draft.id, agents.draftVersionId))
      .leftJoin(deployed, eq(deployed.id, agents.deployedVersionId))
      .where(ne(agents.status, "ARCHIVED"))
      .orderBy(desc(agents.createdAt));
    return rows.map(({ draftSpec, deployedSpec, ...agent }) => ({
      ...agent,
      ...describeSpec(deployedSpec ?? draftSpec),
    }));
  });
}

/**
 * One agent with all its versions (oldest first) and its draft's spec, or undefined if it isn't in this
 * workspace. The draft is what the pages edit, test and review: the latest version, approved or not.
 */
export const getAgent = cache((scope: OrgScope, id: string) =>
  withOrg(scope.organizationId, async (tx) => {
    const [agent] = await tx.select().from(agents).where(eq(agents.id, id));
    if (!agent || agent.status === "ARCHIVED") return undefined;
    const versions = await tx
      .select()
      .from(agentVersions)
      .where(eq(agentVersions.agentId, id))
      .orderBy(asc(agentVersions.number));
    const spec =
      versions.find((v) => v.id === agent.draftVersionId)?.spec ?? null;
    return { agent, versions, ...describeSpec(spec), spec };
  }),
); // cache(): one read per page render, however many parts of the page ask (a no-op outside a render)

/** A new, empty agent (status DRAFT) with an empty draft version 1. Returns its id. */
export function createAgent(scope: OrgScope, name = "Untitled agent") {
  return withOrg(scope.organizationId, (tx) =>
    insertAgent(tx, scope, { name }, null, ["agent.created", {}]),
  );
}

/**
 * A copy of an agent as a new agent with its own version 1. The copy has to be reviewed and approved
 * on its own, so it never starts online. Returns the new id, or undefined if the source isn't here.
 */
export function duplicateAgent(scope: OrgScope, id: string) {
  return withOrg(scope.organizationId, async (tx) => {
    const [source] = await tx
      .select({
        agent: agents,
        draftSpec: draft.spec,
        deployedSpec: deployed.spec,
      })
      .from(agents)
      .leftJoin(draft, eq(draft.id, agents.draftVersionId))
      .leftJoin(deployed, eq(deployed.id, agents.deployedVersionId))
      .where(and(eq(agents.id, id), ne(agents.status, "ARCHIVED")));
    if (!source) return undefined;

    const name = `Copy of ${source.agent.name}`.slice(0, 80);
    const original = source.draftSpec ?? source.deployedSpec;
    const spec = original && {
      ...original,
      agent: { ...original.agent, name },
    };
    return insertAgent(
      tx,
      scope,
      { name, type: source.agent.type, description: source.agent.description },
      spec,
      ["agent.duplicated", { from: id }],
    );
  });
}

/**
 * Deletes an agent from the workspace by archiving it: it disappears from lists, while its versions
 * and (later) call records stay for the record. Refused while the agent is online.
 */
export function archiveAgent(scope: OrgScope, id: string) {
  return withOrg(scope.organizationId, async (tx) => {
    const [agent] = await tx
      .select()
      .from(agents)
      .where(eq(agents.id, id))
      .for("update");
    if (!agent)
      return { ok: false as const, reason: "This agent doesn't exist." };
    const reason = blockedReason(agent.status, "archive");
    if (reason) return { ok: false as const, reason };
    await transition(tx, agent.id, agent.status, "archive");
    await tx
      .update(phoneNumbers)
      .set({ agentId: null })
      .where(eq(phoneNumbers.agentId, agent.id)); // its number is free for another agent
    await audit(tx, scope, "agent.archived", agent.id, { name: agent.name });
    return { ok: true as const };
  });
}

/** Counts for the Overview, and the latest activity in the workspace. */
export function overview(scope: OrgScope) {
  return withOrg(scope.organizationId, async (tx) => {
    const byStatus = await tx
      .select({ status: agents.status, count: sql<number>`count(*)::int` })
      .from(agents)
      .groupBy(agents.status);
    const counts = { total: 0, online: 0, offline: 0, setup: 0 };
    for (const { status, count } of byStatus) {
      const group = STATUS_INFO[status].group;
      if (group === "archived") continue;
      counts.total += count;
      counts[group] += count;
    }
    const activity = await tx
      .select({
        id: auditLogs.id,
        action: auditLogs.action,
        at: auditLogs.createdAt,
        actor: users.name,
        agent: agents.name,
        agentId: agents.id,
        agentStatus: agents.status,
      })
      .from(auditLogs)
      .leftJoin(users, eq(users.id, auditLogs.actorId))
      .leftJoin(agents, sql`${agents.id}::text = ${auditLogs.targetId}`)
      .orderBy(desc(auditLogs.createdAt))
      .limit(8);
    return { counts, activity };
  });
}

/**
 * Saves an edited call flow into the agent's draft version. The whole spec is validated again here,
 * whatever the browser checked; flow problems don't block saving, they keep the agent in CONFIGURING.
 */
export const saveDraftWorkflow = (
  scope: OrgScope,
  id: string,
  workflow: unknown,
): Promise<{ error?: string; problems?: number }> =>
  canManage(scope)
    ? saveDraft(scope, id, { workflow }, "agent.flow_edited")
    : Promise.resolve({
        error: "Only the workspace's owners and admins can change this.",
      });

type SpecChanges = { [part in keyof AgentSpec]?: unknown };

/**
 * Replaces parts of the draft spec (the flow, the voice and languages, the tools), validates the whole
 * spec again, settles the status and audits the change as `action`. `changes` can be worked out from the
 * draft as it is inside the transaction, be why the change is refused, or be null if it's already there.
 */
export function saveDraft(
  scope: OrgScope,
  id: string,
  changes: SpecChanges | ((draft: AgentSpec) => SpecChanges | string | null),
  action: string,
) {
  return withOrg(scope.organizationId, async (tx) => {
    const row = await lockDraft(tx, id);
    if (!row) return { error: "This agent doesn't exist." };
    if (!row.version.spec)
      return { error: "Generate the agent with the builder first." };

    const draft = row.version.spec;
    const changed = typeof changes === "function" ? changes(draft) : changes;
    if (typeof changed === "string") return { error: changed };
    if (changed === null) return { problems: validateWorkflow(draft).length };
    const candidate = { ...draft, ...changed };
    const parsed = AgentSpec.safeParse(candidate);
    if (!parsed.success) {
      // The same words the editor shows next to the step.
      const [first] = listProblems(candidate);
      return {
        error: `Not saved: ${first?.message ?? "the agent isn't valid."}`,
      };
    }
    await writeDraft(tx, scope, row, parsed.data);
    const problems = validateWorkflow(parsed.data).length;
    await settleDesignStatus(tx, row.agent.id, row.agent.status, problems);
    await audit(tx, scope, action, row.agent.id, { problems });
    return { problems };
  });
}

type Draft = NonNullable<Awaited<ReturnType<typeof lockDraft>>>;

/**
 * The agent and its draft version, locked for the transaction; undefined if it's not here or deleted. They're
 * read after the lock, in a second statement: one that waits for a lock still joins the draft as it was before
 * the wait. This needs Postgres's usual READ COMMITTED, where each statement sees what's committed by then.
 */
export async function lockDraft(tx: Tx, id: string) {
  const [locked] = await tx
    .select({ id: agents.id })
    .from(agents)
    .where(and(eq(agents.id, id), ne(agents.status, "ARCHIVED")))
    .for("update");
  if (!locked) return undefined;
  const [row] = await tx
    .select({ agent: agents, version: agentVersions })
    .from(agents)
    .innerJoin(agentVersions, eq(agentVersions.id, agents.draftVersionId))
    .where(eq(agents.id, id));
  return row;
}

/**
 * Puts a spec into the agent's draft version or, once that version is approved, into a new version after it,
 * which becomes the draft. Approved versions never change, and the deployed one stays deployed. Returns the
 * draft's version number.
 */
export async function writeDraft(
  tx: Tx,
  scope: OrgScope,
  { agent, version }: Draft,
  spec: AgentSpec,
) {
  if (version.state === "draft") {
    await tx
      .update(agentVersions)
      .set({ spec })
      .where(eq(agentVersions.id, version.id));
    return version.number;
  }
  const [next] = await tx
    .insert(agentVersions)
    .values({
      organizationId: scope.organizationId,
      agentId: agent.id,
      number: version.number + 1, // the draft is always the latest version
      spec,
      createdBy: scope.userId,
    })
    .returning({ id: agentVersions.id });
  await tx
    .update(agents)
    .set({ draftVersionId: next!.id })
    .where(eq(agents.id, agent.id));
  return version.number + 1;
}

/**
 * Rollback: an earlier approved version's spec becomes the draft again, replacing unapproved changes or as a
 * new version. The deployed version keeps running until the draft is approved.
 */
export function restoreVersion(scope: OrgScope, id: string, versionId: string) {
  return withOrg(scope.organizationId, async (tx) => {
    const row = await lockDraft(tx, id);
    if (!row) return { error: "This agent doesn't exist." };
    const [source] = await tx
      .select()
      .from(agentVersions)
      .where(
        and(
          eq(agentVersions.id, versionId),
          eq(agentVersions.agentId, id),
          eq(agentVersions.state, "approved"),
        ),
      );
    if (!source?.spec)
      return { error: "Only approved versions can be restored." };
    const version = await writeDraft(tx, scope, row, source.spec);
    await audit(tx, scope, "agent.version_restored", id, {
      from: source.number,
      version,
    });
    return { version };
  });
}

/** After the design changes: a flow without problems is ready for review, one with problems isn't. */
export async function settleDesignStatus(
  tx: Tx,
  id: string,
  status: AgentStatus,
  problems: number,
) {
  if (status === "CONFIGURING" && problems === 0)
    await transition(tx, id, status, "draft_complete");
  if (status === "READY_FOR_REVIEW" && problems > 0)
    await transition(tx, id, status, "edit");
}

/** A new agent with the spec as its version 1, in the caller's transaction. Never approved or online. */
export async function insertAgent(
  tx: Tx,
  scope: OrgScope,
  fields: { name: string; type?: string | null; description?: string | null },
  spec: AgentSpec | null,
  [action, data]: [string, Record<string, unknown>],
) {
  const status: AgentStatus = !spec
    ? "DRAFT"
    : validateWorkflow(spec).length === 0
      ? "READY_FOR_REVIEW"
      : "CONFIGURING";
  const [agent] = await tx
    .insert(agents)
    .values({
      ...fields,
      organizationId: scope.organizationId,
      status,
      createdBy: scope.userId,
    })
    .returning({ id: agents.id });
  if (!agent) throw new Error("creating the agent returned no row");
  const [version] = await tx
    .insert(agentVersions)
    .values({
      organizationId: scope.organizationId,
      agentId: agent.id,
      number: 1,
      spec,
      createdBy: scope.userId,
    })
    .returning({ id: agentVersions.id });
  await tx
    .update(agents)
    .set({ draftVersionId: version!.id })
    .where(eq(agents.id, agent.id));
  await audit(tx, scope, action, agent.id, data);
  return agent.id;
}

/**
 * Moves an agent along its lifecycle, with the reason for a FAILED or DEGRADED status; a move the
 * lifecycle doesn't allow is a bug, so it throws.
 */
export async function transition(
  tx: Tx,
  id: string,
  from: AgentStatus,
  event: AgentEvent,
  reason?: string,
) {
  const to = nextStatus(from, event);
  if (!to) throw new Error(`agent ${id}: ${event} isn't allowed from ${from}`);
  await tx
    .update(agents)
    .set({ status: to, statusReason: reason ?? null })
    .where(eq(agents.id, id));
}

/** Records who did what to which agent (or other target) in the workspace's audit log. */
export function audit(
  tx: Tx,
  scope: OrgScope,
  action: string,
  targetId: string,
  data: Record<string, unknown>,
  targetType:
    "agent" | "call" | "document" | "integration" | "workspace" = "agent",
) {
  return tx.insert(auditLogs).values({
    organizationId: scope.organizationId,
    actorId: scope.userId,
    action,
    targetType,
    targetId,
    data,
  });
}

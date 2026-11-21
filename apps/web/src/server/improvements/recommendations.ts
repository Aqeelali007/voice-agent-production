import { AgentSpec, validateWorkflow } from "@voice/agent-config";
import { and, desc, eq, ne } from "drizzle-orm";
import { z } from "zod";

import {
  agents,
  agentVersions,
  callAnalyses,
  calls,
  type Change,
  recommendations,
  users,
} from "@/db/schema";
import { listProblems } from "@/lib/flow/problems";
import type { IssueKind } from "@/lib/improvements";
import {
  audit,
  lockDraft,
  settleDesignStatus,
  writeDraft,
} from "@/server/agents/agents";
import { BuilderError, proposeImprovement } from "@/server/builder/model";
import type { Proposal } from "@/server/builder/schemas";
import { type OrgScope, type Tx, withOrg } from "@/server/tenancy";

// Recommendations (new_features.md 3.2): the issues found in an agent's analysed phone calls, grouped in code by
// kind and flow step and counted in distinct calls. Test calls never count. A group seen in fewer than MIN_CALLS
// calls is an early signal: shown, never approvable, so one unusual call can't reshape the agent. From MIN_CALLS
// on, the model words a proposal once; its change is checked against the draft here, and applied only when a
// person approves it, through writeDraft: a new draft version, never a change to an approved one.

/** Distinct calls an issue needs before it becomes a recommendation. */
export const MIN_CALLS = 3;
const MAX_PROPOSALS = 3; // model calls per refresh; the rest wait for the next analysed call
const MAX_TEXT = 2000;
// shortcut: patterns come from the newest 500 analysed calls (per agent, or the workspace); older calls drop out of
// the counts. Keep running counts per group once workspaces have more.
const MAX_SCAN = 500;

export type Evidence = {
  callId: string;
  startedAt: Date;
  quote: string;
  detail: string;
};
export type IssueGroup = {
  agentId: string;
  key: string;
  kind: IssueKind;
  stepId: string | null;
  calls: Evidence[];
};

/**
 * The newest analysed phone calls' issues, grouped by agent, kind and step; a call counts once per group. Most
 * calls first. Archived agents' calls are left out.
 */
async function issueGroups(tx: Tx, agentId?: string) {
  const rows = await tx
    .select({
      agentId: callAnalyses.agentId,
      callId: callAnalyses.callId,
      startedAt: calls.startedAt,
      result: callAnalyses.result,
    })
    .from(callAnalyses)
    .innerJoin(calls, eq(calls.id, callAnalyses.callId))
    .innerJoin(agents, eq(agents.id, callAnalyses.agentId))
    .where(
      and(
        eq(callAnalyses.status, "done"),
        eq(calls.channel, "phone"),
        ne(agents.status, "ARCHIVED"),
        agentId ? eq(callAnalyses.agentId, agentId) : undefined,
      ),
    )
    .orderBy(desc(calls.startedAt))
    .limit(MAX_SCAN);
  const groups = new Map<string, IssueGroup>();
  const analysed = new Map<string, number>();
  for (const row of rows) {
    analysed.set(row.agentId, (analysed.get(row.agentId) ?? 0) + 1);
    for (const issue of row.result?.issues ?? []) {
      const key = `${issue.kind}:${issue.step_id ?? "-"}`;
      const group = groups.get(`${row.agentId}|${key}`) ?? {
        agentId: row.agentId,
        key,
        kind: issue.kind,
        stepId: issue.step_id,
        calls: [],
      };
      groups.set(`${row.agentId}|${key}`, group);
      if (group.calls.at(-1)?.callId === row.callId) continue; // the same call again
      group.calls.push({
        callId: row.callId,
        startedAt: row.startedAt,
        quote: issue.quote,
        detail: issue.detail,
      });
    }
  }
  return {
    groups: [...groups.values()].sort(
      (a, b) => b.calls.length - a.calls.length,
    ),
    analysed,
  };
}

/**
 * How sure the pattern is: low under MIN_CALLS or in under 5% of the agent's analysed calls, high once it's in
 * twice MIN_CALLS calls and a fifth of them. MIN_CALLS alone decides whether it can be approved.
 */
export function confidence(count: number, analysed: number) {
  if (count < MIN_CALLS || count / analysed < 0.05) return "low" as const;
  return count >= 2 * MIN_CALLS && count / analysed >= 0.2
    ? ("high" as const)
    : ("medium" as const);
}

/**
 * After `callId` was analysed: words a proposal for each of its issue groups that has reached MIN_CALLS and has
 * none yet (one per agent and group, ever: a rejected one isn't proposed again). Only groups the call is in are
 * tried, so a proposal that never fits costs a model call only when that issue comes up again. Model failures
 * are logged; the group is tried again at its next call.
 */
export async function refreshRecommendations(
  organizationId: string,
  callId: string,
) {
  const { due, spec, agentId } = await withOrg(organizationId, async (tx) => {
    const [call] = await tx
      .select({ agentId: calls.agentId, spec: agentVersions.spec })
      .from(calls)
      .innerJoin(agents, eq(agents.id, calls.agentId))
      .innerJoin(agentVersions, eq(agentVersions.id, agents.draftVersionId))
      .where(and(eq(calls.id, callId), ne(agents.status, "ARCHIVED")));
    if (!call) return { due: [], spec: null, agentId: "" };
    const existing = new Set(
      (
        await tx
          .select({ key: recommendations.key })
          .from(recommendations)
          .where(eq(recommendations.agentId, call.agentId))
      ).map((r) => r.key),
    );
    const { groups } = await issueGroups(tx, call.agentId);
    return {
      agentId: call.agentId,
      spec: call.spec,
      due: groups.filter(
        (g) =>
          g.calls.length >= MIN_CALLS &&
          !existing.has(g.key) &&
          g.calls.some((c) => c.callId === callId),
      ),
    };
  });
  if (!spec) return;
  for (const group of due.slice(0, MAX_PROPOSALS)) {
    let proposal: Proposal;
    try {
      proposal = await proposeImprovement(spec, {
        kind: group.kind,
        step_id: group.stepId,
        details: group.calls
          .slice(0, 10)
          .map((c) => (c.quote ? `${c.detail} ("${c.quote}")` : c.detail)),
      });
    } catch (error) {
      if (!(error instanceof BuilderError)) throw error;
      console.warn(`agent ${agentId}: no proposal yet: ${error.message}`);
      continue;
    }
    const change = toChange(proposal.change, spec, group.stepId);
    if (!change) {
      console.warn(`agent ${agentId}: the proposal's change doesn't fit`);
      continue;
    }
    const text = (s: string) => s.trim().slice(0, 500) || "-";
    await withOrg(organizationId, (tx) =>
      tx
        .insert(recommendations)
        .values({
          organizationId,
          agentId,
          key: group.key,
          title: text(proposal.title).slice(0, 120),
          why: text(proposal.why),
          impact: text(proposal.impact),
          risks: text(proposal.risks),
          change,
        })
        .onConflictDoNothing(),
    );
  }
}

/**
 * The model's change as one the draft can take, with the text it replaces; undefined if it doesn't fit. A
 * problem tied to a step may only change that step (or add a rule).
 */
export function toChange(
  change: Proposal["change"],
  spec: AgentSpec,
  stepId: string | null,
): Change | undefined {
  const after = change.text.trim();
  if (!after || after.length > MAX_TEXT) return undefined;
  if (change.kind === "guardrail")
    return spec.guardrails.includes(after)
      ? undefined
      : { kind: "guardrail", after };
  if (stepId !== null && change.step_id !== stepId) return undefined;
  const node = spec.workflow.nodes.find((n) => n.id === change.step_id);
  if (!node || !change.field) return undefined;
  return {
    kind: "node_text",
    node_id: node.id,
    field: change.field,
    before: node[change.field] ?? null,
    after,
  };
}

/** The draft with the change in it, or why it no longer applies. */
export function applyChange(
  spec: AgentSpec,
  change: Change,
): { spec: AgentSpec } | { error: string } {
  if (change.kind === "guardrail")
    return spec.guardrails.includes(change.after)
      ? { error: "The draft already has this rule." }
      : { spec: { ...spec, guardrails: [...spec.guardrails, change.after] } };
  const node = spec.workflow.nodes.find((n) => n.id === change.node_id);
  if (!node)
    return {
      error:
        "The step this changes is no longer in the draft, so it can't be applied. Reject it, or make the change in the flow editor.",
    };
  if ((node[change.field] ?? null) !== change.before)
    return {
      error:
        "The step's text has changed in the draft since this was proposed, so it can't be applied as it is. Reject it, or make the change in the flow editor.",
    };
  return {
    spec: {
      ...spec,
      workflow: {
        ...spec.workflow,
        nodes: spec.workflow.nodes.map((n) =>
          n.id === node.id ? { ...n, [change.field]: change.after } : n,
        ),
      },
    },
  };
}

/**
 * The workspace's recommendations (one agent's, with `agentId`), each with its supporting calls as they are now
 * (calls deleted under retention drop out), and the issue groups without one: early signals. Archived agents'
 * are left out.
 */
export function listImprovements(scope: OrgScope, agentId?: string) {
  return withOrg(scope.organizationId, async (tx) => {
    const { groups, analysed } = await issueGroups(tx, agentId);
    const rows = await tx
      .select({
        recommendation: recommendations,
        agent: agents.name,
        decidedByName: users.name,
      })
      .from(recommendations)
      .innerJoin(agents, eq(agents.id, recommendations.agentId))
      .leftJoin(users, eq(users.id, recommendations.decidedBy))
      .where(
        and(
          ne(agents.status, "ARCHIVED"),
          agentId ? eq(recommendations.agentId, agentId) : undefined,
        ),
      )
      .orderBy(desc(recommendations.createdAt));
    const proposed = new Set(
      rows.map((r) => `${r.recommendation.agentId}|${r.recommendation.key}`),
    );
    const evidence = new Map(
      groups.map((g) => [`${g.agentId}|${g.key}`, g.calls]),
    );
    const names = new Map(
      (await tx.select({ id: agents.id, name: agents.name }).from(agents)).map(
        (a) => [a.id, a.name],
      ),
    );
    return {
      recommendations: rows.map(
        ({ recommendation: r, agent, decidedByName }) => {
          const supporting =
            evidence.get(`${r.agentId}|${r.key}`) ?? ([] as Evidence[]);
          return {
            ...r,
            agent,
            decidedByName,
            kind: r.key.split(":")[0] as IssueKind,
            evidence: supporting,
            analysed: analysed.get(r.agentId) ?? 0,
            confidence: confidence(
              supporting.length,
              analysed.get(r.agentId) ?? 0,
            ),
            snoozed:
              r.status === "open" &&
              r.snoozedUntil !== null &&
              r.snoozedUntil > new Date(),
          };
        },
      ),
      earlySignals: groups
        .filter((g) => !proposed.has(`${g.agentId}|${g.key}`))
        .map((g) => ({ ...g, agent: names.get(g.agentId) ?? "Agent" })),
    };
  });
}

// A browser form sends line breaks as CRLF: stored and compared as LF.
const EditedText = z
  .string()
  .transform((s) => s.replace(/\r\n?/g, "\n").trim())
  .pipe(z.string().min(1).max(MAX_TEXT));

/**
 * Approves a recommendation: its change (with `edited` as the new text, if given) goes into the agent's draft
 * through writeDraft, so an approved version is never touched; the draft then goes through the usual scenario
 * tests and approval, which a person runs. Refused if the pattern is now under MIN_CALLS or the change no longer
 * fits the draft.
 */
export function approveRecommendation(
  scope: OrgScope,
  id: string,
  edited?: unknown,
): Promise<{ error: string } | { version: number; agentId: string }> {
  const text = edited === undefined ? undefined : EditedText.safeParse(edited);
  if (text && !text.success)
    return Promise.resolve({
      error: `Write the change (at most ${MAX_TEXT} characters).`,
    });
  return withOrg(scope.organizationId, async (tx) => {
    const [rec] = await tx
      .select()
      .from(recommendations)
      .where(eq(recommendations.id, id))
      .for("update");
    if (!rec) return { error: "This recommendation doesn't exist." };
    if (rec.status !== "open")
      return { error: `This recommendation was already ${rec.status}.` };
    const row = await lockDraft(tx, rec.agentId);
    if (!row?.version.spec) return { error: "This agent doesn't exist." };
    const { groups } = await issueGroups(tx, rec.agentId);
    const seen = groups.find((g) => g.key === rec.key)?.calls.length ?? 0;
    if (seen < MIN_CALLS)
      return {
        error: `This is now seen in ${seen} of the agent's calls, under the ${MIN_CALLS} needed: it can't be approved as it is.`,
      };

    const edited = text !== undefined && text.data !== rec.change.after;
    const change = edited ? { ...rec.change, after: text.data } : rec.change;
    const applied = applyChange(row.version.spec, change);
    if ("error" in applied) return applied;
    const parsed = AgentSpec.safeParse(applied.spec);
    if (!parsed.success)
      return {
        error: `Not applied: ${listProblems(applied.spec)[0]?.message ?? "the agent wouldn't be valid."}`,
      };
    const version = await writeDraft(tx, scope, row, parsed.data);
    await settleDesignStatus(
      tx,
      row.agent.id,
      row.agent.status,
      validateWorkflow(parsed.data).length,
    );
    await audit(tx, scope, "agent.improvement_applied", row.agent.id, {
      recommendation: rec.id,
      version,
      edited,
    });
    await tx
      .update(recommendations)
      .set({
        status: "approved",
        change,
        snoozedUntil: null,
        decidedBy: scope.userId,
        decidedAt: new Date(),
        appliedVersion: version,
      })
      .where(eq(recommendations.id, rec.id));
    return { version, agentId: row.agent.id };
  });
}

/** Rejects an open recommendation; the same issue isn't proposed again. */
export function rejectRecommendation(
  scope: OrgScope,
  id: string,
): Promise<{ error?: string }> {
  return withOrg(scope.organizationId, async (tx) => {
    const [row] = await tx
      .update(recommendations)
      .set({
        status: "rejected",
        snoozedUntil: null,
        decidedBy: scope.userId,
        decidedAt: new Date(),
      })
      .where(
        and(eq(recommendations.id, id), eq(recommendations.status, "open")),
      )
      .returning({ agentId: recommendations.agentId });
    if (!row) return { error: "This recommendation isn't open." };
    await audit(tx, scope, "agent.improvement_rejected", row.agentId, {
      recommendation: id,
    });
    return {};
  });
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Hides an open recommendation until a date (YYYY-MM-DD, India time), tomorrow to a year ahead. */
export async function snoozeRecommendation(
  scope: OrgScope,
  id: string,
  date: unknown,
): Promise<{ error?: string }> {
  const parsed = z.iso.date().safeParse(date);
  const until = parsed.success && new Date(`${parsed.data}T00:00:00+05:30`);
  if (
    !until ||
    until.getTime() <= Date.now() ||
    until.getTime() > Date.now() + 366 * DAY_MS
  )
    return { error: "Choose a date from tomorrow to a year ahead." };
  return withOrg(scope.organizationId, async (tx) => {
    const [row] = await tx
      .update(recommendations)
      .set({ snoozedUntil: until })
      .where(
        and(eq(recommendations.id, id), eq(recommendations.status, "open")),
      )
      .returning({ agentId: recommendations.agentId });
    if (!row) return { error: "This recommendation isn't open." };
    await audit(tx, scope, "agent.improvement_snoozed", row.agentId, {
      recommendation: id,
      until: parsed.data,
    });
    return {};
  });
}

import type { AgentSpec } from "@voice/agent-config";
import { and, eq, sql } from "drizzle-orm";

import {
  agentVersions,
  callAnalyses,
  callCommitments,
  calls,
} from "@/db/schema";
import type { CallEvent } from "@/lib/call-events";
import {
  analyseCall,
  BuilderError,
  builderConfigured,
} from "@/server/builder/model";
import { asData } from "@/server/builder/prompts";
import type { CallAnalysis } from "@/server/builder/schemas";
import { type OrgScope, withOrg } from "@/server/tenancy";

// Post-call analysis (new_features.md 3.1): each ended phone call is checked once by the application AI after
// the runtime's report has been answered; test calls only from the call page's button. The call is untrusted
// text: it's masked and fenced in the prompt (prompts.ts), and the answer is held to its schema, then to the
// call itself here. Recommendations are refreshed by the caller (refreshRecommendations), after this.

const MAX_ISSUES = 10;
const MAX_COMMITMENTS = 10;
const MIN_QUOTE = 8; // characters: a shorter quote ("yes", "ok") shows nothing
/** An analysis still pending after this crashed: it can be claimed again. */
export const STALE_MS = 10 * 60 * 1000;

/**
 * Analyses one call of the workspace, once: a failed (or crashed) analysis can run again, a finished one can't.
 * Stores what went wrong and what the agent promised. A model failure is stored on the call, never thrown: it
 * must not affect the call's own record. From "call_end" (the runtime's report), test calls are skipped.
 */
export async function analyseCallOnce(
  organizationId: string,
  callId: string,
  trigger: "call_end" | "button" = "button",
): Promise<{ error?: string }> {
  const [call] = await withOrg(organizationId, (tx) =>
    tx
      .select({
        agentId: calls.agentId,
        channel: calls.channel,
        status: calls.status,
        events: calls.events,
        spec: agentVersions.spec,
      })
      .from(calls)
      .innerJoin(agentVersions, eq(agentVersions.id, calls.versionId))
      .where(eq(calls.id, callId)),
  );
  if (!call) return { error: "This call doesn't exist." };
  if (trigger === "call_end" && call.channel !== "phone")
    return { error: "Test calls are analysed only from their page." }; // saves the owner's model credits
  if (
    call.status !== "ended" ||
    !call.spec ||
    !call.events?.some((e) => e.type === "heard")
  )
    return {
      error: "Only calls that ended with the caller speaking are analysed.",
    };
  if (!builderConfigured())
    return { error: "The AI isn't set up, so calls can't be analysed yet." };

  // The claim's time is its token: only the run that holds it may finish, so a late run after a stale reclaim
  // changes nothing.
  const claimedAt = new Date();
  const claimed = await withOrg(organizationId, (tx) =>
    tx
      .insert(callAnalyses)
      .values({
        callId,
        organizationId,
        agentId: call.agentId,
        status: "pending",
        updatedAt: claimedAt,
      })
      .onConflictDoUpdate({
        target: callAnalyses.callId,
        set: { status: "pending", error: null, updatedAt: claimedAt },
        setWhere: sql`${callAnalyses.status} = 'failed' or (${callAnalyses.status} = 'pending' and ${callAnalyses.updatedAt} < ${new Date(claimedAt.getTime() - STALE_MS)})`,
      })
      .returning({ callId: callAnalyses.callId }),
  );
  if (claimed.length === 0) return {}; // analysed already, or being analysed
  const ours = and(
    eq(callAnalyses.callId, callId),
    eq(callAnalyses.status, "pending"),
    eq(callAnalyses.updatedAt, claimedAt),
  );

  const { spec, events } = call;
  let result: CallAnalysis;
  try {
    result = checked(await analyseCall(spec, events), { spec, events });
  } catch (error) {
    if (!(error instanceof BuilderError))
      console.error(`call ${callId}: analysis failed`, error);
    const message =
      error instanceof BuilderError
        ? error.message
        : "The analysis ran into a problem. Please try again.";
    await withOrg(organizationId, (tx) =>
      tx
        .update(callAnalyses)
        .set({ status: "failed", error: message, updatedAt: new Date() })
        .where(ours),
    );
    return { error: message };
  }
  const { rubric, ...stored } = result;
  await withOrg(organizationId, async (tx) => {
    const [finished] = await tx
      .update(callAnalyses)
      .set({
        status: "done",
        result: stored,
        evaluation: rubric,
        error: null,
        updatedAt: new Date(),
      })
      .where(ours)
      .returning({ callId: callAnalyses.callId });
    if (finished && stored.commitments.length)
      await tx.insert(callCommitments).values(
        stored.commitments.map((c) => ({
          organizationId,
          callId,
          type: c.type,
          description: c.description,
          due: c.due,
        })),
      );
  });
  return {};
}

/**
 * The model's answer held to the call: steps must be in the call's flow, quotes must be in what was said (masked
 * as the model saw it), texts and lists are capped, and failed tool runs come from the call's own events. The
 * rubric keeps one verdict per item (the first).
 */
export function checked(
  answer: CallAnalysis,
  { spec, events }: { spec: AgentSpec; events: CallEvent[] },
): CallAnalysis {
  const steps = new Set(spec.workflow.nodes.map((n) => n.id));
  // Only what the caller and the agent said, never steps, tool results or knowledge passages.
  const said = flat(
    events
      .flatMap((e) =>
        e.type === "heard" || e.type === "said" ? [asData(e.text)] : [],
      )
      .join(" "),
  );
  const quoted = (quote: string) =>
    flat(quote).length >= MIN_QUOTE && said.includes(flat(quote))
      ? quote.trim().slice(0, 200)
      : "";
  const issues = answer.issues.slice(0, MAX_ISSUES).map((i) => ({
    kind: i.kind,
    step_id: i.step_id && steps.has(i.step_id) ? i.step_id : null,
    quote: quoted(i.quote),
    detail: i.detail.slice(0, 300),
  }));
  let step: string | null = null;
  for (const e of events) {
    if (e.type === "step") step = steps.has(e.id) ? e.id : null;
    if (
      e.type === "tool" &&
      !e.ok &&
      !e.needs_confirmation &&
      !issues.some((i) => i.kind === "tool_failure" && i.step_id === step)
    )
      issues.push({
        kind: "tool_failure",
        step_id: step,
        quote: asData(`${e.name}: ${e.error ?? "failed"}`).slice(0, 200),
        detail: `The ${e.name} tool failed.`.slice(0, 300),
      });
  }
  return {
    outcome: answer.outcome,
    outcome_note: answer.outcome_note.slice(0, 300),
    issues,
    commitments: answer.commitments
      .slice(0, MAX_COMMITMENTS)
      .map(({ type, description, due }) => ({
        type,
        description: description.slice(0, 300),
        due: due?.slice(0, 100) || null,
      })),
    rubric: answer.rubric
      .filter((r, i, all) => all.findIndex((o) => o.item === r.item) === i)
      .map(({ item, verdict, evidence }) => ({
        item,
        verdict,
        evidence: quoted(evidence),
      })),
  };
}

const flat = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();

/** Still running: pending, and not yet stale (a stale one can be started again). */
export const analysing = (analysis: { status: string; updatedAt: Date }) =>
  analysis.status === "pending" &&
  Date.now() - analysis.updatedAt.getTime() < STALE_MS;

/** A call's analysis, or undefined before one ran or outside this workspace. */
export async function getAnalysis(scope: OrgScope, callId: string) {
  const [row] = await withOrg(scope.organizationId, (tx) =>
    tx.select().from(callAnalyses).where(eq(callAnalyses.callId, callId)),
  );
  return row;
}

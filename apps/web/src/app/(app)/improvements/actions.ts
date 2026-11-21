"use server";

import { refresh } from "next/cache";
import { after } from "next/server";
import { z } from "zod";

import { analyseCallOnce } from "@/server/improvements/analysis";
import {
  assignCommitment,
  updateCommitment,
} from "@/server/improvements/commitments";
import {
  approveRecommendation,
  refreshRecommendations,
  rejectRecommendation,
  snoozeRecommendation,
} from "@/server/improvements/recommendations";
import { requireOrg } from "@/server/tenancy";

// The Improvement Center's and follow-ups' buttons. The workspace always comes from the session; ids from the
// page are only looked up inside it.

export type ActionState = { error?: string; done?: string };

const Id = z.uuid();
const NOT_FOUND = { error: "This doesn't exist." };

/** Approves a recommendation, with the text as edited on the page. */
export async function approveRecommendationAction(
  id: unknown,
  _: ActionState,
  form: FormData,
): Promise<ActionState> {
  const scope = await requireOrg();
  const rec = Id.safeParse(id);
  if (!rec.success) return NOT_FOUND;
  const text = form.get("text");
  const result = await approveRecommendation(
    scope,
    rec.data,
    typeof text === "string" ? text : undefined,
  );
  if ("error" in result) return result;
  refresh();
  return { done: `Added to version ${result.version}, a draft.` };
}

export async function rejectRecommendationAction(
  id: unknown,
): Promise<ActionState> {
  const scope = await requireOrg();
  const rec = Id.safeParse(id);
  if (!rec.success) return NOT_FOUND;
  const result = await rejectRecommendation(scope, rec.data);
  if (!result.error) refresh();
  return result;
}

export async function snoozeRecommendationAction(
  id: unknown,
  _: ActionState,
  form: FormData,
): Promise<ActionState> {
  const scope = await requireOrg();
  const rec = Id.safeParse(id);
  if (!rec.success) return NOT_FOUND;
  const result = await snoozeRecommendation(scope, rec.data, form.get("until"));
  if (!result.error) refresh();
  return result;
}

/** Analyses a call now: one that wasn't analysed, or whose analysis failed. */
export async function analyseCallAction(callId: unknown): Promise<ActionState> {
  const scope = await requireOrg();
  const call = Id.safeParse(callId);
  if (!call.success) return NOT_FOUND;
  const result = await analyseCallOnce(scope.organizationId, call.data);
  // Proposals are model calls: after the answer, and their failure can't undo the saved analysis.
  if (!result.error)
    after(() => refreshRecommendations(scope.organizationId, call.data));
  refresh(); // a failure is stored on the call too
  return result;
}

/** Marks a follow-up done, failed (with why, and whether to try again) or to do again. */
export async function updateCommitmentAction(
  id: unknown,
  _: ActionState,
  form: FormData,
): Promise<ActionState> {
  const scope = await requireOrg();
  const commitment = Id.safeParse(id);
  if (!commitment.success) return NOT_FOUND;
  const result = await updateCommitment(scope, commitment.data, {
    status: form.get("status"),
    failure_reason: form.get("failure_reason") ?? undefined,
    retry_eligible: form.get("retry_eligible") === "on",
  });
  if (!result.error) refresh();
  return result;
}

/** Who sees to a follow-up: a member's id, or "" for nobody. */
export async function assignCommitmentAction(
  id: unknown,
  _: ActionState,
  form: FormData,
): Promise<ActionState> {
  const scope = await requireOrg();
  const commitment = Id.safeParse(id);
  const user = form.get("user");
  const userId = user === "" ? null : Id.safeParse(user).data;
  if (!commitment.success || userId === undefined) return NOT_FOUND;
  const result = await assignCommitment(scope, commitment.data, userId);
  if (!result.error) refresh();
  return { ...result, done: result.error ? undefined : "Saved." };
}

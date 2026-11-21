"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import type { ConfirmState } from "@/components/confirm-button";
import {
  deleteIntegration,
  saveIntegration,
  testIntegration,
} from "@/server/integrations/integrations";
import { requireOrg } from "@/server/tenancy";
import { overLimit } from "@/server/rate-limit";

const Id = z.uuid();

/** Adds (no id) or updates an integration; a new one opens its page, where it can be tested. */
export async function saveIntegrationAction(
  integrationId: string | null,
  input: unknown,
): Promise<{ error?: string; saved?: true }> {
  const scope = await requireOrg();
  const id =
    integrationId === null ? undefined : Id.safeParse(integrationId).data;
  if (integrationId !== null && !id)
    return { error: "This integration doesn't exist." };
  const result = await saveIntegration(scope, id, input);
  if ("error" in result) return result;
  if (!id) redirect(`/integrations/${result.id}`);
  refresh();
  return { saved: true };
}

/** Calls the endpoint with the typed input (a JSON object) and keeps the result. */
export async function testIntegrationAction(
  integrationId: string,
  inputJson: string,
) {
  const scope = await requireOrg();
  const id = Id.safeParse(integrationId);
  if (!id.success)
    return { ok: false, ms: 0, error: "This integration doesn't exist." };
  let input: unknown;
  try {
    input = JSON.parse(inputJson || "{}");
  } catch {
    return {
      ok: false,
      ms: 0,
      error: 'The test input must be JSON, like {"phone": "98480 12345"}.',
    };
  }
  if (typeof input !== "object" || input === null || Array.isArray(input))
    return {
      ok: false,
      ms: 0,
      error: "The test input must be a JSON object: { … }.",
    };
  const limited = await overLimit("integration.call", scope.userId);
  if (limited) return { ok: false, ms: 0, error: limited };
  const result = await testIntegration(
    scope,
    id.data,
    input as Record<string, unknown>,
  );
  refresh(); // the last test shown on the page
  return result;
}

export async function deleteIntegrationAction(
  integrationId: unknown,
): Promise<ConfirmState> {
  const scope = await requireOrg();
  const id = Id.safeParse(integrationId);
  if (!id.success || !(await deleteIntegration(scope, id.data)))
    return { error: "This integration doesn't exist." };
  redirect("/integrations");
}

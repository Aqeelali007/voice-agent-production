"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import {
  LIST_FIELDS,
  OTHER_FIELDS,
  parseHoursLine,
  TEXT_FIELDS,
} from "@/app/(app)/agents/[id]/builder/requirement-fields";
import {
  answer,
  generateDraft,
  sendMessage,
  updateRequirements,
} from "@/server/builder/builder";
import { Requirements } from "@/server/builder/schemas";
import { overLimit } from "@/server/rate-limit";
import { requireOrg } from "@/server/tenancy";

export type BuilderState = { error?: string };

// The AI builder page is turned off; actions are still reachable by POST, so they refuse here.
const BUILDER_ENABLED = false as boolean;
const BUILDER_OFF = "The AI builder is turned off.";

const AgentId = z.uuid();
const Message = z
  .string()
  .trim()
  .min(1, "Write a message first.")
  .max(2000, "Keep messages under 2,000 characters.");

export async function sendMessageAction(
  agentId: string,
  _: BuilderState,
  form: FormData,
): Promise<BuilderState> {
  if (!BUILDER_ENABLED) return { error: BUILDER_OFF };
  const scope = await requireOrg();
  const id = AgentId.safeParse(agentId);
  const text = Message.safeParse(form.get("message") ?? "");
  if (!id.success) return { error: "This agent doesn't exist." };
  if (!text.success) return { error: text.error.issues[0]?.message };
  const limited = await overLimit("builder.message", scope.userId);
  if (limited) return { error: limited };
  const error = await sendMessage(scope, id.data, text.data);
  refresh();
  return { error };
}

/** Answers the last message again after a failed turn. */
export async function retryAction(agentId: string): Promise<BuilderState> {
  if (!BUILDER_ENABLED) return { error: BUILDER_OFF };
  const scope = await requireOrg();
  const id = AgentId.safeParse(agentId);
  if (!id.success) return { error: "This agent doesn't exist." };
  const limited = await overLimit("builder.message", scope.userId);
  if (limited) return { error: limited };
  const error = await answer(scope, id.data);
  refresh();
  return { error };
}

/** The user's own corrections to what the builder knows, from the panel's form. */
export async function saveRequirementsAction(
  agentId: string,
  form: FormData,
): Promise<BuilderState & { saved?: boolean }> {
  if (!BUILDER_ENABLED) return { error: BUILDER_OFF };
  const scope = await requireOrg();
  const id = AgentId.safeParse(agentId);
  if (!id.success) return { error: "This agent doesn't exist." };
  const value = (key: string) => String(form.get(key) ?? "").trim();
  const lines = (key: string) =>
    value(key)
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
  const hours = lines("opening_hours").map(parseHoursLine);
  if (hours.some((h) => !h))
    return {
      error: "Write each line of opening hours like: Mon–Sat 09:00–18:00",
    };
  const minutes = value("max_call_minutes");
  const parsed = Requirements.omit({ workflows: true }).safeParse({
    ...Object.fromEntries(
      Object.keys(TEXT_FIELDS).map((k) => [k, value(k) || null]),
    ),
    ...Object.fromEntries(Object.keys(LIST_FIELDS).map((k) => [k, lines(k)])),
    agent_type: value("agent_type") || null,
    primary_language: value("primary_language") || null,
    other_languages: form
      .getAll("other_languages")
      .filter((l) => l !== value("primary_language")),
    language_switching: form.get("language_switching") === "on",
    opening_hours: hours,
    max_call_minutes: minutes ? Number(minutes) : null,
  });
  if (!parsed.success) {
    const key = String(parsed.error.issues[0]?.path[0]);
    const labels: Record<string, string> = {
      ...TEXT_FIELDS,
      ...LIST_FIELDS,
      ...OTHER_FIELDS,
    };
    return { error: `Check “${labels[key] ?? key}”.` };
  }
  if (JSON.stringify(parsed.data).length > 20_000)
    return { error: "That's too much text; keep the details shorter." };
  const error = await updateRequirements(scope, id.data, parsed.data);
  refresh();
  return error ? { error } : { saved: true };
}

export async function generateAction(agentId: string): Promise<BuilderState> {
  if (!BUILDER_ENABLED) return { error: BUILDER_OFF };
  const scope = await requireOrg();
  const id = AgentId.safeParse(agentId);
  if (!id.success) return { error: "This agent doesn't exist." };
  const limited = await overLimit("builder.generate", scope.userId);
  if (limited) return { error: limited };
  const result = await generateDraft(scope, id.data);
  if (result.error) return { error: result.error };
  redirect(`/agents/${id.data}/flow`); // the visual flow is what the user reviews next
}

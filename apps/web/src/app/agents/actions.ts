"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";

import {
  createAgent,
  type FieldErrors,
  updateAgent,
  validateAgentConfig,
} from "@/server/agents";
import { isKnownVoice } from "@/server/voice-library/library";

export type SaveState =
  | { status: "idle" }
  | { status: "invalid"; errors: FieldErrors }
  | { status: "saved" }
  | { status: "failed"; message: string };

/**
 * Creates the agent (id null, then opens it) or updates it. The input is the whole agent config;
 * a server action is a public endpoint, so it is validated here, not trusted from the form.
 */
export async function saveAgent(
  id: string | null,
  _previous: SaveState,
  input: unknown,
): Promise<SaveState> {
  const result = validateAgentConfig(input);
  if (!result.ok) return { status: "invalid", errors: result.errors };
  if (!isKnownVoice(result.config.voice)) {
    return {
      status: "invalid",
      errors: { voice: "Pick a voice from the voice library." },
    };
  }

  if (id === null) redirect(`/agents/${createAgent(result.config).id}`);

  if (typeof id !== "string" || !updateAgent(id, result.config)) {
    return { status: "failed", message: "This agent no longer exists." };
  }
  refresh(); // the page title shows the agent's name
  return { status: "saved" };
}

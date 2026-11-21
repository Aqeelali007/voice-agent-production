import {
  AgentSpec,
  CallLimit,
  DEFAULT_HANDOFF,
  DEFAULT_SPEECH,
  Handoff,
} from "@voice/agent-config";
import { z } from "zod";

import { same } from "@/lib/versions";
import { voiceProblem } from "@/lib/voice-settings";
import { saveDraft } from "@/server/agents/agents";
import type { OrgScope } from "@/server/tenancy";
import { ownCartesiaVoices } from "@/server/voice-library/cartesia";

const VoiceSettings = z.strictObject({
  languages: AgentSpec.shape.languages,
  voice: AgentSpec.shape.voice,
  speech: AgentSpec.shape.speech,
  // How calls are handled, on the same page. Left out: unchanged; a null limit switches it off.
  call_limit: CallLimit.nullable().optional(),
  handoff: Handoff.optional(),
});

/**
 * Saves the agent's languages, voice, speech delivery and call handling (time limit, human handoff) into its
 * draft, refusing settings the voice can't take. Speech and handoff at their defaults aren't written to a draft
 * without them, so an untouched agent shows no change; a switched-off handoff with its own fallback is kept.
 */
export async function saveVoice(scope: OrgScope, id: string, input: unknown) {
  const parsed = VoiceSettings.safeParse(input);
  if (!parsed.success)
    return {
      error: `Not saved: ${parsed.error.issues[0]?.message ?? "the settings aren't valid."}`,
    };
  const problem = voiceProblem(
    parsed.data.voice,
    ownCartesiaVoices().map((v) => v.voiceId),
  );
  if (problem) return { error: `Not saved: ${problem}` };
  const { speech, call_limit, handoff, ...rest } = parsed.data;
  return saveDraft(
    scope,
    id,
    (draft) => ({
      ...rest,
      ...(speech &&
        (draft.speech || !same(speech, DEFAULT_SPEECH)) && { speech }),
      ...(call_limit !== undefined && { call_limit: call_limit ?? undefined }),
      ...(handoff &&
        (draft.handoff || !same(handoff, DEFAULT_HANDOFF)) && { handoff }),
    }),
    "agent.voice_changed",
  );
}

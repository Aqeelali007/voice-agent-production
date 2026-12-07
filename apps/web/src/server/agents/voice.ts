import {
  AgentSpec,
  CallLimit,
  Conversation,
  DEFAULT_CONVERSATION,
  DEFAULT_HANDOFF,
  DEFAULT_SPEECH,
  Handoff,
  Speech,
} from "@voice/agent-config";
import { z } from "zod";

import { same } from "@/lib/versions";
import { voiceProblem } from "@/lib/voice-settings";
import { saveDraft } from "@/server/agents/agents";
import { closingFlags, makeFlexible } from "@/server/builder/build-agent";
import type { OrgScope } from "@/server/tenancy";
import { ownCartesiaVoices } from "@/server/voice-library/cartesia";
import { canManage } from "@/server/workspace";

// Each part left out is kept as it is in the draft. A null limit switches it off.
const VoiceSettings = z.strictObject({
  languages: AgentSpec.shape.languages.optional(),
  voice: AgentSpec.shape.voice.optional(),
  // Only what the Voice tab edits; the draft's other speech fields are kept as they are.
  speech: Speech.pick({ honorific: true, pronunciations: true }).optional(),
  call_limit: CallLimit.nullable().optional(),
  handoff: Handoff.optional(),
  conversation: Conversation.optional(),
});

/**
 * Saves the parts given of the agent's languages, voice, speech delivery and call handling (time limit, human
 * handoff) into its current draft, refusing settings the voice can't take. Speech and handoff at their defaults
 * aren't written to a draft without them, so an untouched agent shows no change; a switched-off handoff with
 * its own fallback is kept.
 */
export async function saveVoice(scope: OrgScope, id: string, input: unknown) {
  if (!canManage(scope)) return MANAGERS_ONLY;
  const parsed = VoiceSettings.safeParse(input);
  if (!parsed.success)
    return {
      error: `Not saved: ${parsed.error.issues[0]?.message ?? "the settings aren't valid."}`,
    };
  const { languages, voice, speech, call_limit, handoff, conversation } =
    parsed.data;
  const problem =
    voice &&
    voiceProblem(
      voice,
      ownCartesiaVoices().map((v) => v.voiceId),
    );
  if (problem) return { error: `Not saved: ${problem}` };
  return saveDraft(
    scope,
    id,
    (draft) => {
      // A left-out honorific is removed (the field was emptied); fields the Voice tab doesn't show are kept.
      const merged = speech && {
        ...(draft.speech ?? DEFAULT_SPEECH),
        honorific: undefined,
        ...speech,
      };
      return {
        ...(languages && { languages }),
        ...(voice && { voice }),
        ...(merged &&
          (draft.speech || !same(merged, DEFAULT_SPEECH)) && {
            speech: merged,
          }),
        ...(call_limit !== undefined && {
          call_limit: call_limit ?? undefined,
        }),
        ...(handoff &&
          (draft.handoff || !same(handoff, DEFAULT_HANDOFF)) && { handoff }),
        ...(conversation &&
          (draft.conversation || !same(conversation, DEFAULT_CONVERSATION)) && {
            conversation,
          }),
      };
    },
    "agent.voice_changed",
  );
}

const MANAGERS_ONLY = {
  error: "Only the workspace's owners and admins can change this.",
};

/**
 * Moves an older step-by-step agent's draft to flexible conversation, with the flexible checks applied
 * (makeFlexible). Returns the closing-line flags for the owner to review before approving.
 */
export async function switchToFlexible(scope: OrgScope, id: string) {
  if (!canManage(scope)) return MANAGERS_ONLY;
  let flags: string[] = [];
  const saved = await saveDraft(
    scope,
    id,
    (draft) => {
      if (draft.conversation?.mode === "open")
        return "This agent already uses flexible conversation.";
      const fixed = makeFlexible(draft);
      flags = closingFlags(fixed).map((p) => p.message);
      return {
        conversation: {
          mode: "open",
          end_uninterested: draft.conversation?.end_uninterested ?? false,
        },
        workflow: fixed.workflow,
        outcome_schema: fixed.outcome_schema,
      };
    },
    "agent.voice_changed",
  );
  return "error" in saved ? saved : { ...saved, flags };
}

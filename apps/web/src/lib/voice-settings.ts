import type {
  AgentSpec,
  CallLimit,
  Conversation,
  Handoff,
  Speech,
} from "@voice/agent-config";
import catalogue from "@voice/voice-catalog/sarvam.json";

import { same } from "@/lib/versions";

// What each voice lets you change, so the voice page only offers settings that really work. The runtime
// applies them the same way (services/voice/voice/tts.py); the ranges are the providers' own.

export type Voice = AgentSpec["voice"];
export type Range = readonly [min: number, max: number];
export type Capabilities = {
  speed: Range;
  pitch?: Range;
  expressiveness?: Range;
};

const V4_FLASH = new Set(catalogue["bulbul:v4-flash"]);
const V3 = new Set(catalogue["bulbul:v3"]);

/** The Sarvam model a voice belongs to: each voice works only with its own model. */
export const sarvamModel = (voiceId: string) =>
  V4_FLASH.has(voiceId)
    ? "bulbul:v4-flash"
    : V3.has(voiceId)
      ? "bulbul:v3"
      : undefined;

/** The settings this voice accepts, or undefined if it isn't a known voice. */
export function capabilities(
  voice: Pick<Voice, "provider" | "voice_id">,
): Capabilities | undefined {
  if (voice.provider === "cartesia") return { speed: [0.6, 1.5] };
  if (V4_FLASH.has(voice.voice_id))
    return { speed: [0.5, 2], pitch: [-0.75, 0.75] };
  if (V3.has(voice.voice_id))
    return { speed: [0.5, 2], expressiveness: [0.01, 1] };
  return undefined;
}

const within = (value: number, [min, max]: Range) =>
  value >= min && value <= max;

/**
 * Why this voice setting can't be saved, in the user's words; undefined when it's fine. Cartesia voices
 * must be among `cartesiaVoices` (yours, from the server's ownCartesiaVoices).
 */
export function voiceProblem(
  voice: Voice,
  cartesiaVoices: readonly string[] = [],
): string | undefined {
  if (voice.provider === "cartesia" && !cartesiaVoices.includes(voice.voice_id))
    return "That voice isn't one of your Cartesia voices.";
  const can = capabilities(voice);
  if (!can) return "That voice isn't in the voice library.";
  if (!within(voice.speed, can.speed))
    return `Speed must be between ${can.speed[0]} and ${can.speed[1]}.`;
  if (
    voice.pitch !== undefined &&
    !(can.pitch && within(voice.pitch, can.pitch))
  )
    return can.pitch
      ? "Pitch is out of range."
      : "This voice's pitch can't be changed.";
  if (
    voice.expressiveness !== undefined &&
    !(can.expressiveness && within(voice.expressiveness, can.expressiveness))
  )
    return can.expressiveness
      ? "Expressiveness is out of range."
      : "This voice's expressiveness can't be changed.";
  return undefined;
}

/** The voice switched to another one: settings the new voice doesn't take are dropped, speed kept in range. */
export function switchVoice(
  current: Voice,
  next: Pick<Voice, "provider" | "voice_id">,
): Voice {
  const can = capabilities(next) ?? { speed: [0.5, 2] as const };
  const speed = Math.min(Math.max(current.speed, can.speed[0]), can.speed[1]);
  return {
    provider: next.provider,
    voice_id: next.voice_id,
    speed,
    ...(current.ambience && { ambience: current.ambience }), // the background sound isn't the voice's
    ...(current.polish && { polish: true }), // nor is the voice filter
    ...(can.pitch && current.pitch !== undefined && { pitch: current.pitch }),
    ...(can.expressiveness &&
      current.expressiveness !== undefined && {
        expressiveness: current.expressiveness,
      }),
  };
}

export type VoiceSettings = {
  languages: AgentSpec["languages"];
  voice: Voice;
  speech: Speech;
  callLimit: CallLimit | null;
  handoff: Handoff;
  conversation: Conversation;
};

/** The settings as the server takes them; speech only the parts the Voice tab edits. */
const sent = ({
  languages,
  voice,
  speech,
  callLimit,
  handoff,
  conversation,
}: VoiceSettings) => ({
  languages,
  voice,
  speech: {
    honorific: speech.honorific?.trim() || undefined,
    // Empty rows are dropped.
    pronunciations: speech.pronunciations.filter(
      (p) => p.word.trim() || p.say_as.trim(),
    ),
  },
  call_limit: callLimit,
  handoff: {
    ...handoff,
    team: handoff.team?.trim() || undefined,
    destination: handoff.destination?.trim() || undefined,
  },
  conversation,
});

const PARTS = {
  voice: ["languages", "voice", "speech"],
  calls: ["call_limit", "handoff", "conversation"],
} as const;

/**
 * What one tab saves: only its own sections that differ from `loaded` (what the tab loaded or last saved).
 * The server puts them into the current draft and keeps the rest, so another tab or session with an older
 * copy can't overwrite changes it never made.
 */
export function settingsToSave(
  part: "voice" | "calls",
  current: VoiceSettings,
  loaded: VoiceSettings,
): Partial<ReturnType<typeof sent>> {
  const now = sent(current);
  const was = sent(loaded);
  return Object.fromEntries(
    PARTS[part]
      .filter((section) => !same(now[section], was[section]))
      .map((section) => [section, now[section]]),
  );
}

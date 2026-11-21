import type {
  AgentSpec,
  CallLimit,
  Handoff,
  Speech,
} from "@voice/agent-config";
import catalogue from "@voice/voice-catalog/sarvam.json";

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
    ...(can.pitch && current.pitch !== undefined && { pitch: current.pitch }),
    ...(can.expressiveness &&
      current.expressiveness !== undefined && {
        expressiveness: current.expressiveness,
      }),
  };
}

/**
 * What one tab saves: the Voice tab leaves the call settings out (the server keeps them unchanged), so it
 * can't overwrite them with an old copy. The Settings tab sends the voice settings too, as last saved,
 * because the server requires them; saving revalidates both tabs so that copy is fresh.
 */
export function settingsToSave(
  part: "voice" | "calls",
  saved: {
    languages: AgentSpec["languages"];
    voice: Voice;
    speech: Speech;
    callLimit: CallLimit | null;
    handoff: Handoff;
  },
) {
  const { languages, voice, speech, callLimit, handoff } = saved;
  const voiceSettings = {
    languages,
    voice,
    speech: {
      ...speech,
      honorific: speech.honorific?.trim() || undefined,
      // Empty rows are dropped.
      pronunciations: speech.pronunciations.filter(
        (p) => p.word.trim() || p.say_as.trim(),
      ),
    },
  };
  if (part === "voice") return voiceSettings;
  return {
    ...voiceSettings,
    call_limit: callLimit,
    handoff: {
      ...handoff,
      team: handoff.team?.trim() || undefined,
      destination: handoff.destination?.trim() || undefined,
    },
  };
}

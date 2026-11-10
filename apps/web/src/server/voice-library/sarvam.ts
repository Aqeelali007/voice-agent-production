import catalogue from "@voice/voice-catalog/sarvam.json";

import type { LibraryVoice } from "@/lib/voices";

/** Language tags inside bulbul:v4-flash ids (<name>_<tag>_<style>), as in services/voice/voice/voices.py. */
export const SARVAM_LANGUAGES: Record<string, string> = {
  te: "Telugu",
  hi: "Hindi",
  en: "English",
  enhi: "Hinglish",
  ta: "Tamil",
  kn: "Kannada",
  mr: "Marathi",
  bn: "Bengali",
  gu: "Gujarati",
  pa: "Punjabi",
  as: "Assamese",
};

const capitalized = (word: string) =>
  word.charAt(0).toUpperCase() + word.slice(1);

function sarvamVoice(voiceId: string, model: string): LibraryVoice {
  if (model === "bulbul:v3") {
    return {
      provider: "sarvam",
      voiceId,
      label: capitalized(voiceId),
      group: "Sarvam Bulbul v3 · all languages",
      languageTag: null,
    };
  }
  const [name, tag, ...style] = voiceId.split("_");
  return {
    provider: "sarvam",
    voiceId,
    label: `${capitalized(name)} · ${style.join(" ")}`,
    group: `Sarvam Bulbul v4-flash · ${SARVAM_LANGUAGES[tag] ?? tag}`,
    languageTag: tag,
  };
}

/** Every Sarvam voice: bulbul:v4-flash personas (each made for one language) and bulbul:v3 speakers (any). */
export const SARVAM_VOICES: LibraryVoice[] = Object.entries(catalogue).flatMap(
  ([model, ids]) => ids.map((id) => sarvamVoice(id, model)),
);

export const SARVAM_VOICE_IDS = new Set(SARVAM_VOICES.map((v) => v.voiceId));

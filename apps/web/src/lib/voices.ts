import type { AgentSpec } from "@voice/agent-config";

/** One voice an agent can use: a Sarvam stock voice, or a Cartesia voice in the library. */
export type LibraryVoice = {
  provider: AgentSpec["voice"]["provider"];
  voiceId: string;
  label: string;
  /** The heading it's listed under, such as "Sarvam Bulbul v4-flash · Telugu". */
  group: string;
  /** The language the voice was made for (Sarvam personas); null when it suits any language. */
  languageTag: string | null;
};

/** Voices under their group headings, keeping the order they came in. */
export function groupVoices(
  voices: LibraryVoice[],
): [group: string, voices: LibraryVoice[]][] {
  const groups = new Map<string, LibraryVoice[]>();
  for (const voice of voices) {
    groups.set(voice.group, [...(groups.get(voice.group) ?? []), voice]);
  }
  return [...groups];
}

/**
 * Best first for an agent speaking `language` (te-IN, hi-IN, en-IN): your own Cartesia voices, then
 * voices made for that language, then any-language voices, then the rest.
 */
export function orderForLanguage(
  voices: LibraryVoice[],
  language: string,
): LibraryVoice[] {
  const tag = language.split("-")[0];
  const rank = (voice: LibraryVoice) =>
    voice.provider === "cartesia"
      ? 0
      : voice.languageTag === tag
        ? 1
        : voice.languageTag === null
          ? 2
          : 3;
  return [...voices].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      a.group.localeCompare(b.group) ||
      a.label.localeCompare(b.label),
  );
}

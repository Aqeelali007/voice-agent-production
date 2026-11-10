"use client";

import type { VoiceRef } from "@voice/agent-config";

import type { ControlProps } from "@/components/form-field";
import {
  NativeSelect,
  NativeSelectOptGroup,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { groupVoices, type LibraryVoice, orderForLanguage } from "@/lib/voices";

const key = (provider: string, voiceId: string) => `${provider}:${voiceId}`;

/** Every voice in the library, grouped, best first for the agent's language. */
export function VoicePicker({
  voices,
  language,
  value,
  onChange,
  ...control
}: ControlProps & {
  voices: LibraryVoice[];
  language: string;
  value: VoiceRef;
  onChange: (voice: VoiceRef) => void;
}) {
  const ordered = orderForLanguage(voices, language);
  const selected = key(value.provider, value.voice_id);
  const inLibrary = ordered.some(
    (voice) => key(voice.provider, voice.voiceId) === selected,
  );

  return (
    <NativeSelect
      {...control}
      className="w-full"
      value={selected}
      onChange={(e) => {
        const [provider, ...id] = e.target.value.split(":");
        onChange({
          provider: provider as VoiceRef["provider"],
          voice_id: id.join(":"),
        });
      }}
    >
      {!inLibrary && (
        <NativeSelectOption value={selected}>
          {value.voice_id} (not in the voice library)
        </NativeSelectOption>
      )}
      {groupVoices(ordered).map(([group, items]) => (
        <NativeSelectOptGroup key={group} label={group}>
          {items.map((voice) => (
            <NativeSelectOption
              key={key(voice.provider, voice.voiceId)}
              value={key(voice.provider, voice.voiceId)}
            >
              {voice.label}
            </NativeSelectOption>
          ))}
        </NativeSelectOptGroup>
      ))}
    </NativeSelect>
  );
}

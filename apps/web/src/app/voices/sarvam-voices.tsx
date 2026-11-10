"use client";

import { useState } from "react";

import { FormField } from "@/components/form-field";
import { OptionsSelect } from "@/components/options-select";
import { groupVoices, type LibraryVoice, orderForLanguage } from "@/lib/voices";

/** Sarvam's voices for one language: its personas, then the v3 speakers that work in every language. */
export function SarvamVoices({
  voices,
  languages,
}: {
  voices: LibraryVoice[];
  languages: Record<string, string>;
}) {
  const [language, setLanguage] = useState("te");
  const shown = orderForLanguage(
    voices.filter((v) => v.languageTag === language || v.languageTag === null),
    language,
  );

  return (
    <div className="grid gap-6">
      <div className="max-w-xs">
        <FormField id="sarvam-language" label="Language">
          {(control) => (
            <OptionsSelect
              {...control}
              options={languages}
              value={language}
              onChange={setLanguage}
            />
          )}
        </FormField>
      </div>
      {groupVoices(shown).map(([group, items]) => (
        <div key={group} className="grid gap-2">
          <h3 className="font-medium">
            {group}{" "}
            <span className="font-normal text-muted-foreground">
              ({items.length})
            </span>
          </h3>
          <ul className="grid gap-x-6 gap-y-2 sm:grid-cols-2 lg:grid-cols-3">
            {items.map((voice) => (
              <li key={voice.voiceId} className="min-w-0">
                <p className="truncate">{voice.label}</p>
                <p className="truncate font-mono text-xs text-muted-foreground">
                  {voice.voiceId}
                </p>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

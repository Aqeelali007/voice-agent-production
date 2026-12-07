"use client";

import {
  AMBIENCE_SOUNDS,
  type AmbienceSound,
  type AgentSpec,
  type CallLimit,
  type Conversation,
  DEFAULT_CONVERSATION,
  DEFAULT_HANDOFF,
  DEFAULT_SPEECH,
  type Handoff,
  LANGUAGES,
  type Speech,
} from "@voice/agent-config";
import { PlayIcon, PlusIcon, SquareIcon, Trash2Icon } from "lucide-react";
import { useEffect, useRef, useState, useTransition } from "react";
import { flushSync } from "react-dom";

import { saveVoiceAction } from "@/app/(app)/agents/[id]/voice/actions";
import {
  CallLimitSection,
  ConversationSection,
  HandoffSection,
} from "@/app/(app)/agents/[id]/voice/call-settings";
import { Choice } from "@/components/choice";
import { FormField } from "@/components/form-field";
import { OptionsSelect } from "@/components/options-select";
import { Section } from "@/components/section";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Slider as RangeSlider } from "@/components/ui/slider";
import { LANGUAGE_NAMES } from "@/lib/format";
import {
  capabilities,
  type Range,
  settingsToSave,
  switchVoice,
  type Voice,
  type VoiceSettings,
} from "@/lib/voice-settings";
import { groupVoices, type LibraryVoice, orderForLanguage } from "@/lib/voices";

type Languages = AgentSpec["languages"];
type Pronunciation = Speech["pronunciations"][number];

export const MOST_PRONUNCIATIONS = 50;

export const normalizePronunciations = (rows: Pronunciation[]) =>
  rows.filter((row) => row.word.trim() || row.say_as.trim());

export const previewKey = (voice: Voice, language: string) =>
  JSON.stringify([
    voice.voice_id,
    voice.speed,
    voice.pitch,
    voice.expressiveness,
    language,
  ]);

export const normalizeLanguages = (
  current: Languages,
  change: Partial<Languages>,
): Languages => {
  const next = { ...current, ...change };
  return {
    ...next,
    secondary: next.secondary.filter((language) => language !== next.primary),
  };
};

export const callSettingsProblem = (
  part: "voice" | "calls",
  callLimit: CallLimit | null,
  handoff: Handoff,
) =>
  part === "calls" &&
  [
    ...(callLimit ? [callLimit.max_seconds, callLimit.warn_seconds] : []),
    handoff.max_wait_secs,
  ].some(Number.isNaN)
    ? "Not saved: fill in the call length and waiting times."
    : undefined;

/** What's missing from a half-written pronunciation, in the user's words. */
export const pronunciationProblem = ({ word, say_as }: Pronunciation) =>
  !word.trim() && say_as.trim()
    ? "Write the word as it's written."
    : word.trim() && !say_as.trim()
      ? "Write how to say it."
      : undefined;

const SARVAM_DEFAULT_EXPRESSIVENESS = 0.6; // what Sarvam uses when it isn't set

/**
 * The draft's voice settings, saved by one action. `part` picks what this page shows and saves: "voice" (languages,
 * voice, speech) or "calls" (call length and handoff); see settingsToSave.
 */
export function VoiceForm({
  agentId,
  voices = [],
  timeZones,
  part,
  ...saved
}: {
  agentId: string;
  part: "voice" | "calls";
  languages: Languages;
  voice: Voice;
  speech?: Speech;
  callLimit?: CallLimit;
  handoff?: Handoff;
  conversation?: Conversation;
  voices?: LibraryVoice[]; // the Voice tab's library; the Settings tab doesn't show it
  timeZones: readonly string[];
}) {
  // What this page loaded or last saved: only what differs from it is sent (see settingsToSave).
  const [loaded, setLoaded] = useState<VoiceSettings>(() => ({
    languages: saved.languages,
    voice: saved.voice,
    speech: saved.speech ?? DEFAULT_SPEECH,
    callLimit: saved.callLimit ?? null,
    handoff: saved.handoff ?? DEFAULT_HANDOFF,
    conversation: saved.conversation ?? DEFAULT_CONVERSATION,
  }));
  const [languages, setLanguages] = useState(loaded.languages);
  const [voice, setVoice] = useState(loaded.voice);
  const [speech, setSpeech] = useState(loaded.speech);
  const [callLimit, setCallLimit] = useState(loaded.callLimit);
  const [handoff, setHandoff] = useState(loaded.handoff);
  const [conversation, setConversation] = useState(loaded.conversation);
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();
  const [saving, startSaving] = useTransition();
  const can = capabilities(voice);

  const changeLanguages = (change: Partial<Languages>) => {
    setLanguages((current) => normalizeLanguages(current, change));
    setMessage(undefined);
  };
  const changeVoice = (next: Voice) => {
    setVoice(next);
    setMessage(undefined);
  };

  const changeSpeech = (change: Partial<Speech>) => {
    setSpeech((current) => ({ ...current, ...change }));
    setMessage(undefined);
  };

  const save = () => {
    // Each tab checks and saves only its own settings.
    const callProblem = callSettingsProblem(part, callLimit, handoff);
    if (callProblem) {
      setMessage({
        text: callProblem,
        error: true,
      });
      return;
    }
    // Half-written pronunciations are finished first.
    if (part === "voice" && speech.pronunciations.some(pronunciationProblem)) {
      setMessage({
        text: "Not saved: finish or remove the pronunciations marked above.",
        error: true,
      });
      return;
    }
    const current = {
      languages,
      voice,
      speech,
      callLimit,
      handoff,
      conversation,
    };
    startSaving(async () => {
      const outcome = await saveVoiceAction(
        agentId,
        settingsToSave(part, current, loaded),
      );
      if (!outcome.error) setLoaded(current);
      if (!outcome.error && part === "voice") {
        setSpeech((current) => ({
          ...current,
          pronunciations: normalizePronunciations(current.pronunciations),
        }));
      }
      setMessage(
        outcome.error
          ? { text: outcome.error, error: true }
          : {
              text: outcome.problems
                ? `Saved · the call flow still has ${outcome.problems} to fix`
                : "Saved",
            },
      );
    });
  };

  const saveBar = (
    <div
      className="flex w-full min-w-0 flex-wrap items-center gap-3 border-t pt-6"
      aria-label="Save voice settings"
    >
      <Button onClick={save} disabled={saving}>
        {saving ? "Saving…" : "Save"}
      </Button>
      <p
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className={
          message?.error
            ? "min-w-0 flex-1 break-words text-destructive"
            : "min-w-0 flex-1 break-words text-muted-foreground"
        }
      >
        {message?.text}
      </p>
    </div>
  );

  if (part === "calls")
    return (
      <div className="grid w-full max-w-2xl grid-cols-1 gap-8 min-w-0 pb-16">
        <CallLimitSection
          limit={callLimit}
          onChange={(limit) => {
            setCallLimit(limit);
            setMessage(undefined);
          }}
        />
        <HandoffSection
          handoff={handoff}
          timeZones={timeZones}
          onChange={(next) => {
            setHandoff(next);
            setMessage(undefined);
          }}
        />
        <ConversationSection
          conversation={conversation}
          onChange={(next) => {
            setConversation(next);
            setMessage(undefined);
          }}
        />
        {saveBar}
      </div>
    );

  return (
    <div className="grid w-full max-w-5xl grid-cols-1 items-start gap-5 min-w-0 pb-16 xl:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
      <div className="grid min-w-0 grid-cols-1 gap-5">
        <Section
          title="Languages"
          description="What the agent speaks with callers."
        >
          <FormField id="primary-language" label="Main language">
            {(control) => (
              <OptionsSelect
                {...control}
                options={LANGUAGE_NAMES}
                value={languages.primary}
                onChange={(primary) => changeLanguages({ primary })}
              />
            )}
          </FormField>
          <fieldset className="grid min-w-0 gap-2">
            <legend className="mb-2 font-medium">Other languages</legend>
            {LANGUAGES.filter((l) => l !== languages.primary).map(
              (language) => (
                <label
                  key={language}
                  htmlFor={`secondary-${language}`}
                  className="flex min-w-0 flex-wrap items-center gap-2"
                >
                  <input
                    id={`secondary-${language}`}
                    type="checkbox"
                    className="accent-primary"
                    checked={languages.secondary.includes(language)}
                    onChange={(e) =>
                      changeLanguages({
                        secondary: e.target.checked
                          ? [...languages.secondary, language]
                          : languages.secondary.filter((l) => l !== language),
                      })
                    }
                  />
                  {LANGUAGE_NAMES[language]}
                </label>
              ),
            )}
          </fieldset>
          <Choice
            id="auto-detect"
            checked={languages.auto_detect}
            onChange={(auto_detect) => changeLanguages({ auto_detect })}
            label="Detect the caller's language"
            description="From the caller's first words, instead of always starting in the main language."
          />
          <Choice
            id="allow-switching"
            checked={languages.allow_switching}
            onChange={(allow_switching) => changeLanguages({ allow_switching })}
            label="Switch languages when the caller does"
          />
          <Choice
            id="keep-english"
            checked={languages.keep_english_terms}
            onChange={(keep_english_terms) =>
              changeLanguages({ keep_english_terms })
            }
            label="Keep English words as they are"
            description="Brand names, numbers and technical words callers say in English."
          />
        </Section>
        <Section
          title="Speech delivery"
          description="How the agent addresses callers."
        >
          <FormField
            id="honorific"
            label="How to address callers"
            description="Optional: the respectful word the agent uses for callers."
          >
            {(control) => (
              <Input
                {...control}
                maxLength={40}
                placeholder="అండి, జీ, sir or madam"
                value={speech.honorific ?? ""}
                onChange={(e) => changeSpeech({ honorific: e.target.value })}
              />
            )}
          </FormField>
        </Section>
        <Section
          title="Pronunciations"
          description="Correct words the voice gets wrong, and show how they should sound."
        >
          <Pronunciations
            rows={speech.pronunciations}
            onChange={(pronunciations) => changeSpeech({ pronunciations })}
          />
        </Section>
        <Section
          title="Background sound"
          description="An optional sound played softly under the agent's voice."
        >
          <Ambience
            value={voice.ambience}
            onChange={(ambience) => changeVoice({ ...voice, ambience })}
          />
        </Section>
        <Section
          title="Voice filter"
          description="Works with any voice provider."
        >
          <Choice
            id="voice-filter"
            checked={voice.polish === true}
            onChange={(on) =>
              changeVoice({ ...voice, polish: on ? true : undefined })
            }
            label="Clean up the voice for phone calls"
            description="Removes low rumble and harshness, adds a little warmth and keeps loudness steady with no clipping."
          />
        </Section>
      </div>

      <Section
        title="Voice"
        description={
          voices.some((v) => v.provider === "cartesia")
            ? "Your own Cartesia voice, then real Sarvam voices; those made for the main language come first."
            : "Real Sarvam voices; those made for the main language come first."
        }
      >
        <VoiceLibrary
          voices={voices}
          language={languages.primary}
          value={voice}
          onChange={(id) =>
            changeVoice(
              switchVoice(voice, {
                provider:
                  voices.find((v) => v.voiceId === id)?.provider ?? "sarvam",
                voice_id: id,
              }),
            )
          }
        />
        {can && (
          <Slider
            id="speed"
            label="Speed"
            range={can.speed}
            value={voice.speed}
            format={(v) => `${v.toFixed(2)}×`}
            onChange={(speed) => changeVoice({ ...voice, speed })}
          />
        )}
        {can?.pitch && (
          <Slider
            id="pitch"
            label="Pitch"
            description="Lower sounds deeper."
            range={can.pitch}
            value={voice.pitch ?? 0}
            format={(v) => (v > 0 ? `+${v.toFixed(2)}` : v.toFixed(2))}
            onChange={(pitch) => changeVoice({ ...voice, pitch })}
          />
        )}
        {can?.expressiveness && (
          <Slider
            id="expressiveness"
            label="Expressiveness"
            description="Higher sounds livelier, but can add glitches."
            range={can.expressiveness}
            value={voice.expressiveness ?? SARVAM_DEFAULT_EXPRESSIVENESS}
            format={(v) => v.toFixed(2)}
            onChange={(expressiveness) =>
              changeVoice({ ...voice, expressiveness })
            }
          />
        )}
        {voice.provider === "sarvam" ? (
          <Sample
            key={previewKey(voice, languages.primary)}
            voice={voice}
            language={languages.primary}
          />
        ) : (
          <p className="text-muted-foreground">
            Samples are made with Sarvam voices only. Hear your own voice in a
            voice call on the agent&apos;s Test page.
          </p>
        )}
      </Section>

      {saveBar}
    </div>
  );
}

function Slider({
  id,
  label,
  description,
  range: [min, max],
  step = 0.01,
  value,
  format,
  onChange,
}: {
  id: string;
  label: string;
  description?: string;
  range: Range;
  step?: number;
  value: number;
  format: (value: number) => string;
  onChange: (value: number) => void;
}) {
  return (
    <FormField
      id={id}
      label={
        <span className="flex w-full justify-between">
          {label}
          <output htmlFor={id} className="font-normal tabular-nums">
            {format(value)}
          </output>
        </span>
      }
      description={description}
    >
      {(control) => (
        <input
          {...control}
          type="range"
          className="w-full accent-primary"
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(e) => onChange(Number(e.target.value))}
        />
      )}
    </FormField>
  );
}

/** Words the voice gets wrong, and how to say them: rows with add and remove. */
function Pronunciations({
  rows,
  onChange,
}: {
  rows: Pronunciation[];
  onChange: (rows: Pronunciation[]) => void;
}) {
  const add = useRef<HTMLButtonElement>(null);
  const update = (i: number, change: Partial<Pronunciation>) =>
    onChange(rows.map((row, j) => (j === i ? { ...row, ...change } : row)));
  const full = rows.length >= MOST_PRONUNCIATIONS;

  return (
    <fieldset
      className="grid min-w-0 gap-3"
      aria-describedby="pronunciations-description"
    >
      <legend className="mb-1 font-medium">Pronunciations</legend>
      <p id="pronunciations-description" className="text-muted-foreground">
        Words the voice says wrong, such as brand names, and how to say them.
      </p>
      {rows.length > 0 && (
        <ul className="grid gap-3">
          {rows.map((row, i) => {
            const id = `pronunciation-${i}`;
            const problem = pronunciationProblem(row);
            const blank = (value: string) =>
              problem && !value.trim()
                ? { "aria-invalid": true, "aria-describedby": `${id}-error` }
                : {};
            return (
              <li key={i} className="grid gap-1">
                <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
                  <label htmlFor={`${id}-word`} className="sr-only">
                    Written as, pronunciation {i + 1}
                  </label>
                  <Input
                    id={`${id}-word`}
                    maxLength={60}
                    placeholder="Written as"
                    value={row.word}
                    onChange={(e) => update(i, { word: e.target.value })}
                    {...blank(row.word)}
                  />
                  <label htmlFor={`${id}-say-as`} className="sr-only">
                    Say it as, pronunciation {i + 1}
                  </label>
                  <Input
                    id={`${id}-say-as`}
                    maxLength={120}
                    placeholder="Say it as"
                    value={row.say_as}
                    onChange={(e) => update(i, { say_as: e.target.value })}
                    {...blank(row.say_as)}
                  />
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Remove ${row.word.trim() || `pronunciation ${i + 1}`}`}
                    onClick={() => {
                      // Rendered first: at the limit, Add is only enabled again after this row goes.
                      flushSync(() => onChange(rows.filter((_, j) => j !== i)));
                      add.current?.focus();
                    }}
                  >
                    <Trash2Icon aria-hidden />
                  </Button>
                </div>
                {problem && (
                  <p id={`${id}-error`} className="text-destructive">
                    {problem}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          ref={add}
          variant="outline"
          size="sm"
          disabled={full}
          onClick={() => {
            // Into the new row, and off Add before the 50th row disables it.
            flushSync(() => onChange([...rows, { word: "", say_as: "" }]));
            document
              .getElementById(`pronunciation-${rows.length}-word`)
              ?.focus();
          }}
        >
          <PlusIcon aria-hidden />
          Add a pronunciation
        </Button>
        {full && (
          <p className="text-muted-foreground">
            That&apos;s the most: {MOST_PRONUNCIATIONS}.
          </p>
        )}
      </div>
    </fieldset>
  );
}

/** The voice library as cards to pick from (radio buttons), under their group headings, with a search. */
function VoiceLibrary({
  voices,
  language,
  value,
  onChange,
}: {
  voices: LibraryVoice[];
  language: string;
  value: Voice;
  onChange: (voiceId: string) => void;
}) {
  const [query, setQuery] = useState("");
  const known = voices.some((v) => v.voiceId === value.voice_id);
  const q = query.trim().toLowerCase();
  const shown = orderForLanguage(voices, language).filter(
    (v) => !q || `${v.label} ${v.group}`.toLowerCase().includes(q),
  );
  const card = (voiceId: string, label: string, note?: string) => (
    <label
      key={voiceId}
      className="flex cursor-pointer items-start gap-2 rounded-lg border p-3 hover:bg-muted has-checked:border-primary has-checked:bg-muted has-focus-visible:ring-3 has-focus-visible:ring-ring/50"
    >
      <input
        type="radio"
        name="voice"
        className="mt-0.5 accent-primary"
        value={voiceId}
        checked={value.voice_id === voiceId}
        onChange={() => onChange(voiceId)}
      />
      <span className="grid min-w-0 gap-0.5">
        <span className="truncate font-medium">{label}</span>
        {note && <span className="text-xs text-muted-foreground">{note}</span>}
      </span>
    </label>
  );

  return (
    <fieldset className="grid gap-3">
      <legend className="mb-2 font-medium">Voice</legend>
      <label htmlFor="voice-search" className="sr-only">
        Search voices
      </label>
      <Input
        id="voice-search"
        type="search"
        placeholder="Search voices"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {!known && (
        <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {card(value.voice_id, value.voice_id, "Not in the voice library")}
        </div>
      )}
      {shown.length === 0 && (
        <p className="text-muted-foreground">No voice matches “{query}”.</p>
      )}
      {groupVoices(shown).map(([group, items]) => (
        <div key={group} className="grid min-w-0 gap-2">
          <h3 className="text-xs font-medium text-muted-foreground">{group}</h3>
          <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {items.map((v) =>
              card(
                v.voiceId,
                v.label,
                v.provider === "cartesia" ? "Your own voice" : undefined,
              ),
            )}
          </div>
        </div>
      ))}
    </fieldset>
  );
}

/** Plays a short sample, made on the server with the voice's current settings. */
function Sample({ voice, language }: { voice: Voice; language: string }) {
  const [audio, setAudio] = useState<string>();
  const [status, setStatus] = useState<string>();
  const [loading, startLoading] = useTransition();
  const audioRef = useRef<string | undefined>(undefined);
  useEffect(
    () => () => {
      if (audioRef.current) URL.revokeObjectURL(audioRef.current);
    },
    [],
  );

  const play = () =>
    startLoading(async () => {
      setStatus(undefined);
      const response = await fetch("/api/voice-preview", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          voice: { ...voice, ambience: undefined }, // the sample has the voice filter, not the ambience
          language,
        }),
      }).catch(() => undefined);
      if (!response?.ok) {
        const body = await response?.json().catch(() => undefined);
        setStatus(
          body?.error?.message ??
            "The sample couldn't be made. Please try again.",
        );
        return;
      }
      if (audioRef.current) URL.revokeObjectURL(audioRef.current);
      const next = URL.createObjectURL(await response.blob());
      audioRef.current = next;
      setAudio(next);
    });

  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="outline" onClick={play} disabled={loading}>
          <PlayIcon aria-hidden />
          {loading ? "Making the sample…" : "Play a sample"}
        </Button>
        <p className="text-muted-foreground">
          Each new sample uses a little Sarvam credit; replays are free.
        </p>
      </div>
      {audio && <audio controls autoPlay src={audio} className="w-full" />}
      <p role="status" className="text-destructive">
        {status}
      </p>
    </div>
  );
}

const AMBIENCE_NAMES: Record<AmbienceSound, string> = {
  call_center: "Call center",
  general_store: "General store",
  hotel: "Hotel",
  office: "Office",
  quiet: "Quiet room",
};
const DEFAULT_AMBIENCE_VOLUME = 0.45; // the recommended level

/** None or one background sound, its volume (0-100%) and a play button per sound to hear it in the browser. */
function Ambience({
  value,
  onChange,
}: {
  value: Voice["ambience"];
  onChange: (ambience: Voice["ambience"]) => void;
}) {
  const [playing, setPlaying] = useState<AmbienceSound>();
  const audio = useRef<HTMLAudioElement | null>(null);
  const stop = () => {
    audio.current?.pause();
    audio.current = null;
    setPlaying(undefined);
  };
  useEffect(() => () => audio.current?.pause(), []);
  useEffect(() => {
    if (audio.current)
      audio.current.volume = value?.volume ?? DEFAULT_AMBIENCE_VOLUME;
  }, [value?.volume]);

  const toggle = (sound: AmbienceSound) => {
    const wasPlaying = playing === sound;
    stop();
    if (wasPlaying) return;
    const next = new Audio(`/api/ambience/${sound}`);
    next.loop = true;
    next.volume = value?.volume ?? DEFAULT_AMBIENCE_VOLUME;
    next.onended = next.onerror = () => setPlaying(undefined);
    audio.current = next;
    setPlaying(sound);
    next.play().catch(() => setPlaying(undefined));
  };
  const choose = (sound?: AmbienceSound) => {
    if (playing && playing !== sound) stop();
    onChange(
      sound && { sound, volume: value?.volume ?? DEFAULT_AMBIENCE_VOLUME },
    );
  };

  return (
    <div className="grid gap-4">
      <fieldset className="grid min-w-0 gap-2">
        <legend className="sr-only">Background sound</legend>
        {[undefined, ...AMBIENCE_SOUNDS].map((sound) => (
          <div key={sound ?? "none"} className="flex items-center gap-2">
            <label className="flex min-w-0 flex-1 items-center gap-2">
              <input
                type="radio"
                name="ambience"
                className="accent-primary"
                checked={value?.sound === sound}
                onChange={() => choose(sound)}
              />
              {sound ? AMBIENCE_NAMES[sound] : "None"}
            </label>
            {sound && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => toggle(sound)}
                aria-label={`${playing === sound ? "Stop" : "Play"} ${AMBIENCE_NAMES[sound]}`}
              >
                {playing === sound ? (
                  <SquareIcon aria-hidden />
                ) : (
                  <PlayIcon aria-hidden />
                )}
              </Button>
            )}
          </div>
        ))}
      </fieldset>
      {value && (
        <div className="grid gap-2">
          <div className="flex justify-between font-medium">
            Volume
            <output className="font-normal tabular-nums">
              {Math.round(value.volume * 100)}%
            </output>
          </div>
          <RangeSlider
            aria-label="Background sound volume"
            min={0}
            max={1}
            step={0.01}
            value={value.volume}
            onValueChange={(volume) => onChange({ ...value, volume })}
          />
          <p className="text-muted-foreground">
            Recommended: 45%. Higher levels can drown out the agent.
          </p>
        </div>
      )}
    </div>
  );
}

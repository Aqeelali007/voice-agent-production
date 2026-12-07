import { describe, expect, test } from "vitest";

import { DEFAULT_HANDOFF, DEFAULT_SPEECH } from "@voice/agent-config";

import {
  capabilities,
  settingsToSave,
  switchVoice,
  voiceProblem,
} from "@/lib/voice-settings";

const v4 = {
  provider: "sarvam" as const,
  voice_id: "aarti_hi_customer",
  speed: 1,
}; // bulbul:v4-flash
const v3 = { provider: "sarvam" as const, voice_id: "shubh", speed: 1 }; // bulbul:v3

describe("voice settings", () => {
  test("each voice offers only what its provider supports", () => {
    expect(capabilities(v4)).toEqual({ speed: [0.5, 2], pitch: [-0.75, 0.75] });
    expect(capabilities(v3)).toEqual({
      speed: [0.5, 2],
      expressiveness: [0.01, 1],
    });
    expect(capabilities({ provider: "cartesia", voice_id: "any" })).toEqual({
      speed: [0.6, 1.5],
    });
    expect(
      capabilities({ provider: "sarvam", voice_id: "made_up" }),
    ).toBeUndefined();
  });

  test.each([
    [v4, undefined],
    [{ ...v4, pitch: -0.2 }, undefined],
    [{ ...v3, expressiveness: 0.8 }, undefined],
    [{ ...v3, pitch: 0.1 }, "This voice's pitch can't be changed."],
    [
      { ...v4, expressiveness: 0.5 },
      "This voice's expressiveness can't be changed.",
    ],
    [{ ...v4, pitch: 0.9 }, "Pitch is out of range."],
    [{ ...v4, voice_id: "made_up" }, "That voice isn't in the voice library."],
    [
      { provider: "cartesia" as const, voice_id: "a", speed: 1 },
      "That voice isn't one of your Cartesia voices.",
    ],
  ])("%o → %s", (voice, problem) => {
    expect(voiceProblem(voice)).toBe(problem);
  });

  test("your own Cartesia voices take speed only", () => {
    const mine = { provider: "cartesia" as const, voice_id: "a", speed: 1 };
    expect(voiceProblem(mine, ["a"])).toBeUndefined();
    expect(voiceProblem({ ...mine, speed: 2 }, ["a"])).toBe(
      "Speed must be between 0.6 and 1.5.",
    );
    expect(voiceProblem({ ...mine, pitch: 0.1 }, ["a"])).toBe(
      "This voice's pitch can't be changed.",
    );
    expect(voiceProblem({ ...mine, voice_id: "b" }, ["a"])).toBe(
      "That voice isn't one of your Cartesia voices.",
    );
  });

  test("switching voices keeps the background sound", () => {
    const ambience = { sound: "hotel" as const, volume: 0.2 };
    expect(switchVoice({ ...v4, ambience }, v3).ambience).toEqual(ambience);
  });

  test("switching voices keeps the voice filter", () => {
    expect(switchVoice({ ...v4, polish: true }, v3).polish).toBe(true);
    expect(switchVoice(v4, v3)).not.toHaveProperty("polish");
  });

  test("switching voices drops settings the new voice doesn't take", () => {
    expect(switchVoice({ ...v4, pitch: -0.3, speed: 1.2 }, v3)).toEqual({
      ...v3,
      speed: 1.2,
    });
    expect(switchVoice({ ...v3, expressiveness: 0.9 }, v4)).toEqual(v4);
    expect(
      switchVoice({ ...v4, pitch: -0.3 }, { ...v4, voice_id: "anand_hi_news" }),
    ).toEqual({
      ...v4,
      voice_id: "anand_hi_news",
      pitch: -0.3,
    });
    expect(
      switchVoice({ ...v4, speed: 2 }, { provider: "cartesia", voice_id: "c" })
        .speed,
    ).toBe(1.5);
  });
});

describe("each voice settings tab saves only its own part", () => {
  const saved = {
    languages: {
      primary: "te-IN",
      secondary: [],
      auto_detect: false,
      allow_switching: true,
      keep_english_terms: true,
    },
    voice: v3,
    speech: {
      ...DEFAULT_SPEECH,
      match_caller_pace: true,
      honorific: " అండి ",
      pronunciations: [
        { word: "", say_as: "" },
        { word: "Smile", say_as: "smyle" },
      ],
    },
    callLimit: { max_seconds: 300, warn_seconds: 240 },
    handoff: { ...DEFAULT_HANDOFF, team: "  ", destination: " +910000000000 " },
    conversation: { mode: "guided", end_uninterested: false },
  } as Parameters<typeof settingsToSave>[1];

  test("nothing changed: nothing is sent, so the server keeps everything", () => {
    expect(settingsToSave("voice", saved, saved)).toEqual({});
    expect(settingsToSave("calls", saved, saved)).toEqual({});
  });

  test("the Voice tab sends only its changed sections, never the call limit or handoff", () => {
    const changed = {
      ...saved,
      speech: { ...saved.speech, honorific: "గారు" },
      callLimit: null,
      handoff: DEFAULT_HANDOFF,
    };
    expect(settingsToSave("voice", changed, saved)).toEqual({
      speech: {
        honorific: "గారు",
        pronunciations: [{ word: "Smile", say_as: "smyle" }],
      },
    });
    const sent = settingsToSave(
      "voice",
      { ...saved, voice: { ...v3, speed: 1.2 } },
      saved,
    );
    expect(sent).toEqual({ voice: { ...v3, speed: 1.2 } });
  });

  test("speech is sent as the Voice tab edits it: trimmed, empty rows dropped, nothing it doesn't show", () => {
    const sent = settingsToSave("voice", saved, {
      ...saved,
      speech: DEFAULT_SPEECH,
    });
    expect(sent).toEqual({
      speech: {
        honorific: "అండి",
        pronunciations: [{ word: "Smile", say_as: "smyle" }],
      },
    });
    // Only blank rows or spaces differ: not a change.
    expect(
      settingsToSave("voice", saved, {
        ...saved,
        speech: {
          ...saved.speech,
          honorific: "అండి",
          pronunciations: [{ word: "Smile", say_as: "smyle" }],
        },
      }),
    ).toEqual({});
  });

  test("the Settings tab sends only its changed call settings, never the voice", () => {
    const changed = {
      ...saved,
      languages: { ...saved.languages, auto_detect: true },
      handoff: { ...saved.handoff, max_wait_secs: 90 },
    };
    expect(settingsToSave("calls", changed, saved)).toEqual({
      handoff: {
        ...saved.handoff,
        max_wait_secs: 90,
        team: undefined,
        destination: "+910000000000",
      },
    });
    expect(
      settingsToSave("calls", { ...saved, callLimit: null }, saved),
    ).toEqual({ call_limit: null });
    const open = { mode: "open", end_uninterested: true } as const;
    expect(
      settingsToSave("calls", { ...saved, conversation: open }, saved),
    ).toEqual({ conversation: open });
    expect(
      settingsToSave("voice", { ...saved, conversation: open }, saved),
    ).toEqual({});
  });
});

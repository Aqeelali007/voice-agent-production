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
  } as Parameters<typeof settingsToSave>[1];

  test("the Voice tab leaves the call limit and handoff out, so the server keeps them", () => {
    const sent = settingsToSave("voice", saved);
    expect(sent).not.toHaveProperty("call_limit");
    expect(sent).not.toHaveProperty("handoff");
    expect(sent.voice).toEqual(v3);
    expect(sent.speech.match_caller_pace).toBe(true);
    expect(sent.speech.honorific).toBe("అండి");
    expect(sent.speech.pronunciations).toEqual([
      { word: "Smile", say_as: "smyle" },
    ]);
  });

  test("the Settings tab sends its call settings and the voice settings unchanged", () => {
    const sent = settingsToSave("calls", saved);
    expect(sent).toMatchObject({
      languages: saved.languages,
      voice: saved.voice,
      call_limit: { max_seconds: 300, warn_seconds: 240 },
      handoff: { team: undefined, destination: "+910000000000" },
    });
    expect(sent.speech.match_caller_pace).toBe(true);
    expect(settingsToSave("calls", { ...saved, callLimit: null })).toHaveProperty(
      "call_limit",
      null,
    );
  });
});

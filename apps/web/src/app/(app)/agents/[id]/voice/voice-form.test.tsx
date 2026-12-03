import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";

import { DEFAULT_HANDOFF, DEFAULT_SPEECH } from "@voice/agent-config";

import {
  applyCallbackAllowed,
  applyFallback,
  CallLimitSection,
  HandoffSection,
} from "./call-settings";
import {
  callSettingsProblem,
  normalizeLanguages,
  MOST_PRONUNCIATIONS,
  normalizePronunciations,
  previewKey,
  pronunciationProblem,
  VoiceForm,
} from "./voice-form";

const voice = {
  provider: "sarvam" as const,
  voice_id: "aarti_hi_customer",
  speed: 1,
  pitch: 0,
};

const languages: Parameters<typeof normalizeLanguages>[0] = {
  primary: "hi-IN",
  secondary: ["en-IN"],
  auto_detect: true,
  allow_switching: true,
  keep_english_terms: true,
};

describe("voice settings presentation", () => {
  test("renders an operational section hierarchy and 320-safe wrapping", () => {
    const html = renderToStaticMarkup(
      <VoiceForm
        agentId="agent-1"
        part="voice"
        languages={languages}
        voice={voice}
        speech={DEFAULT_SPEECH}
        voices={[]}
        timeZones={["UTC"]}
      />,
    );

    for (const title of [
      "Languages",
      "Voice",
      "Speech delivery",
      "Pronunciations",
    ]) {
      expect(html).toContain(title);
    }
    // Calls no longer make listening sounds or match the caller's pace, so neither is offered.
    expect(html).toContain("How to address callers");
    expect(html).not.toMatch(/listening|backchannel|\bpace\b/i);
    expect(html).toContain("grid-cols-1");
    expect(html).toContain("min-w-0");
    expect(html).toContain("flex-wrap");
    expect(html).toContain("sm:grid-cols-2");
  });

  test("keeps call limit and human handoff sections in the calls workspace", () => {
    const callLimitHtml = renderToStaticMarkup(
      <CallLimitSection
        limit={{ max_seconds: 600, warn_seconds: 60 }}
        onChange={() => {}}
      />,
    );
    const handoffHtml = renderToStaticMarkup(
      <HandoffSection
        handoff={DEFAULT_HANDOFF}
        timeZones={["UTC", "Asia/Kolkata"]}
        onChange={() => {}}
      />,
    );

    expect(callLimitHtml).toContain("Call length");
    expect(callLimitHtml).toContain("Longest call (minutes)");
    expect(handoffHtml).toContain("Human handoff");
    expect(handoffHtml).toContain("When someone can take calls");
    expect(handoffHtml).toContain("flex-wrap");
    expect(handoffHtml).toContain("grid-cols-1");
  });

  test("validates incomplete pronunciations", () => {
    expect(pronunciationProblem({ word: "", say_as: "smyle" })).toBe(
      "Write the word as it's written.",
    );
    expect(pronunciationProblem({ word: "Smile", say_as: "" })).toBe(
      "Write how to say it.",
    );
    expect(MOST_PRONUNCIATIONS).toBe(50);
  });

  test("preserves language and call-limit validation behavior", () => {
    expect(
      normalizeLanguages(languages, {
        primary: "en-IN",
        secondary: ["hi-IN", "en-IN"],
      }),
    ).toEqual({
      ...languages,
      primary: "en-IN",
      secondary: ["hi-IN"],
    });
    expect(callSettingsProblem("voice", null, DEFAULT_HANDOFF)).toBeUndefined();
    expect(callSettingsProblem("calls", null, DEFAULT_HANDOFF)).toBeUndefined();
    expect(
      callSettingsProblem(
        "calls",
        { max_seconds: Number.NaN, warn_seconds: 60 },
        DEFAULT_HANDOFF,
      ),
    ).toBe("Not saved: fill in the call length and waiting times.");
  });

  test("preserves handoff and fallback/callback coupling", () => {
    expect(applyFallback(DEFAULT_HANDOFF, "callback").callback_allowed).toBe(
      true,
    );
    expect(applyFallback(DEFAULT_HANDOFF, "callback").fallback).toBe(
      "callback",
    );

    const callbackFallback = {
      ...DEFAULT_HANDOFF,
      fallback: "callback" as const,
      callback_allowed: true,
    };
    expect(applyCallbackAllowed(callbackFallback, false)).toMatchObject({
      callback_allowed: false,
      fallback: "message",
    });
  });

  test("keeps voice preview copy and save-bar live states", () => {
    const html = renderToStaticMarkup(
      <VoiceForm
        agentId="agent-1"
        part="voice"
        languages={languages}
        voice={voice}
        speech={DEFAULT_SPEECH}
        voices={[]}
        timeZones={["UTC"]}
      />,
    );
    expect(html).toContain("Play a sample");
    expect(html).toContain("Each new sample uses a little Sarvam credit");
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
  });

  test("normalizes pronunciation rows and preview keys", () => {
    expect(
      normalizePronunciations([
        { word: "", say_as: "" },
        { word: "Smile", say_as: "smyle" },
      ]),
    ).toEqual([{ word: "Smile", say_as: "smyle" }]);

    expect(previewKey(voice, "hi-IN")).not.toBe(previewKey(voice, "en-IN"));
    expect(previewKey(voice, "hi-IN")).not.toBe(
      previewKey({ ...voice, speed: 1.2 }, "hi-IN"),
    );
  });
});

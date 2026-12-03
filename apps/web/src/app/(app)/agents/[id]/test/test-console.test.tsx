import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";

import {
  TestConsolePresentation,
  type TestConsolePresentationProps,
} from "./test-console-presentation";
import { LatencySummary, startupFailureMessage } from "./test-console";

const idleProps: TestConsolePresentationProps = {
  mode: "text",
  chosen: null,
  status: "idle",
  languages: ["en", "es"],
  speaking: "en",
  message: undefined,
  step: undefined,
  collected: {},
  activity: [],
  lines: [],
  latency: undefined,
  draft: "",
  starting: false,
  audioRef: { current: null },
  onStart: () => {},
  onEnd: () => {},
  onModeChange: () => {},
  onChooseLanguage: () => {},
  onDraftChange: () => {},
  onSend: () => {},
};

describe("test console latency", () => {
  test("labels reply processing separately from cumulative audio time", () => {
    const html = renderToStaticMarkup(
      <LatencySummary
        latency={{
          stt_final: 300,
          llm_first_token: 900,
          tts_first_byte: 1100,
          audio_out: 1200,
        }}
      />,
    );

    expect(html).toContain("1.20 s after the caller stopped");
    expect(html).toContain("reply processing 0.60 s");
    expect(html).not.toContain("reply text 0.60 s cumulative");
  });

  describe("test console startup recovery", () => {
    test("gives action and client-load failures distinct recoverable messages", () => {
      expect(startupFailureMessage("session", new Error("unavailable"))).toBe(
        "The test call couldn't be created. Try again.",
      );
      expect(startupFailureMessage("client", new Error("chunk failed"))).toBe(
        "The voice test client couldn't load. Check the browser connection, then try again.",
      );
    });

    test("uses the microphone message only for connection permission failures", () => {
      const blocked = new DOMException("Permission denied", "NotAllowedError");

      expect(
        startupFailureMessage("connect", blocked, "http://localhost:8765"),
      ).toBe(
        "The microphone is blocked. Allow it for this page and start again.",
      );
      expect(startupFailureMessage("client", blocked)).toBe(
        "The voice test client couldn't load. Check the browser connection, then try again.",
      );
    });

    test("preserves the runtime troubleshooting note for connection failures", () => {
      expect(
        startupFailureMessage(
          "connect",
          new Error("connection failed"),
          "http://localhost:8765",
        ),
      ).toBe(
        "Couldn't reach the voice runtime at http://localhost:8765. Is it running? (cd services/voice, then uv run python -m voice.bot -t webrtc)",
      );
    });
  });
});

describe("test console studio", () => {
  test("keeps transcript and composer dominant with a separate desktop inspector", () => {
    const html = renderToStaticMarkup(
      <TestConsolePresentation {...idleProps} />,
    );

    expect(html).toContain('data-slot="test-console-studio"');
    expect(html).toContain("lg:grid-cols-[minmax(0,1fr)_20rem]");
    expect(html).toContain('data-slot="test-console-transcript"');
    expect(html).toContain('data-slot="test-console-composer"');
    expect(html).toContain('data-slot="test-console-inspector"');
    expect(html).toContain("Start test call");
  });

  test("renders all current diagnostics in compact expandable sections", () => {
    const html = renderToStaticMarkup(
      <TestConsolePresentation
        {...idleProps}
        status="live"
        step={{
          type: "step",
          id: "greeting",
          name: "Welcome",
          kind: "greeting",
        }}
        collected={{ name: "Sam" }}
        activity={[{ type: "clarification", kind: "repeat" }]}
        latency={{
          stt_final: 300,
          llm_first_token: 900,
          tts_first_byte: 1100,
          audio_out: 1200,
        }}
      />,
    );

    expect(html).toContain("<details");
    expect(html).toContain("Current step");
    expect(html).toContain("Welcome");
    expect(html).toContain("Caller details");
    expect(html).toContain("Sam");
    expect(html).toContain("Tools, knowledge and changes");
    expect(html).toContain("Asked the caller to repeat");
    expect(html).toContain("Last reply");
  });

  test("uses only real call session states in idle controls", () => {
    const html = renderToStaticMarkup(
      <TestConsolePresentation {...idleProps} />,
    );

    expect(html).toContain("Ready to test");
    expect(html).toContain('data-state="idle"');
    expect(html).not.toContain("Speaking");
    expect(html).not.toContain("Processing");
  });

  test("keeps transition controls explicit and swaps to end call when live", () => {
    const starting = renderToStaticMarkup(
      <TestConsolePresentation {...idleProps} status="starting" starting />,
    );
    const live = renderToStaticMarkup(
      <TestConsolePresentation {...idleProps} status="live" />,
    );

    expect(starting).toContain("Starting…");
    expect(starting).toContain("Opening the test session.");
    expect(starting).toContain('disabled=""');
    expect(starting).not.toContain("End call");
    expect(live).toContain("End call");
    expect(live).not.toContain("Start test call");
  });

  test("offers recovery after an error and a fresh call after one ends", () => {
    const failed = renderToStaticMarkup(
      <TestConsolePresentation
        {...idleProps}
        message={{ text: "The call couldn't start.", error: true }}
      />,
    );
    const ended = renderToStaticMarkup(
      <TestConsolePresentation {...idleProps} status="ended" />,
    );

    expect(failed).toContain("Try again");
    expect(failed).toContain("The call couldn&#x27;t start.");
    expect(ended).toContain("Start a new call");
  });

  test("states the microphone only from the real call status in voice mode", () => {
    const idle = renderToStaticMarkup(
      <TestConsolePresentation {...idleProps} mode="voice" />,
    );
    const live = renderToStaticMarkup(
      <TestConsolePresentation {...idleProps} mode="voice" status="live" />,
    );

    expect(idle).toContain("Microphone off");
    expect(live).toContain("Microphone on");
  });

  test("keeps the connecting control disabled from call status alone", () => {
    const html = renderToStaticMarkup(
      <TestConsolePresentation
        {...idleProps}
        status="starting"
        starting={false}
      />,
    );

    expect(html).toContain("Starting…");
    expect(html).toContain('disabled=""');
    expect(html).not.toContain("End call");
  });
});

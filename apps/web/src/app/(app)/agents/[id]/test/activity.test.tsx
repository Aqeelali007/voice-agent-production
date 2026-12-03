import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";

import { Activity } from "./activity";

describe("call activity", () => {
  test("a listening sound is a quiet line, not something the agent said", () => {
    const html = renderToStaticMarkup(
      <Activity
        event={{ type: "backchannel", text: "హ్మ్.", language: "te-IN" }}
      />,
    );
    expect(html).toBe(
      '<p class="text-xs text-muted-foreground">Listening sound: “హ్మ్.”</p>',
    );
  });

  test("a language switch that failed is a visible error line, naming the language and why", () => {
    const html = renderToStaticMarkup(
      <Activity
        event={{
          type: "language_error",
          language: "Indian English",
          error: "Speech recognition couldn't reconnect.",
        }}
      />,
    );
    expect(html).toContain("Couldn&#x27;t switch to Indian English");
    expect(html).toContain("Speech recognition couldn&#x27;t reconnect.");
    expect(html).toContain("wrap-break-word");
  });

  test.each([
    [
      { type: "clarification", kind: "partial" } as const,
      "Asked the caller to repeat part of it",
    ],
    [
      { type: "clarification", kind: "repeat" } as const,
      "Asked the caller to repeat",
    ],
    [
      { type: "not_understood", turns: 3 } as const,
      "Couldn&#x27;t hear the caller after 3 tries",
    ],
    [
      { type: "not_understood", turns: 1 } as const,
      "Couldn&#x27;t hear the caller after 1 try",
    ],
  ])(
    "a clarification or a caller it couldn't hear is a readable line (%#)",
    (event, words) => {
      expect(renderToStaticMarkup(<Activity event={event} />)).toBe(
        `<p class="text-muted-foreground">${words}</p>`,
      );
    },
  );
});

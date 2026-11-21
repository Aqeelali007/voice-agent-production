import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";

import { LatencySummary } from "./test-console";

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
});

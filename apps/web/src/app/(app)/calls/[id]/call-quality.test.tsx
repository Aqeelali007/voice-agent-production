import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";

import { measuredChecks } from "@/lib/quality";

import { CallQuality } from "./call-quality";

describe("call quality on the call page", () => {
  const measured = measuredChecks({
    status: "ended",
    outcome: "time_limit",
    heard: true,
    events: [],
  });

  test("measured checks and the AI's verdicts sit under their own headings, with evidence", () => {
    const html = renderToStaticMarkup(
      <CallQuality
        measured={measured}
        judged={[
          { item: "policy", verdict: "fail", evidence: "it's free today" },
          { item: "objective", verdict: "pass", evidence: "" },
        ]}
        judgedNote="unused"
        followUps={{ verdict: "pass", evidence: "All 1 marked done." }}
      />,
    );
    const ai = html.indexOf("Judged by AI");
    expect(html.indexOf("Measured from the call")).toBeLessThan(ai);
    expect(html.indexOf("Cut off at its time limit.")).toBeLessThan(ai);
    expect(html.slice(ai)).toContain("Kept to the business rules");
    expect(html.slice(ai)).toContain("“it&#x27;s free today”");
    expect(html.slice(ai)).toContain("No quote given.");
    // Promises are found by the AI, so their line sits with its verdicts, not the measured checks.
    expect(html.indexOf("Promised follow-ups done")).toBeGreaterThan(ai);
    expect(html.slice(ai)).toContain("All 1 marked done.");
    expect(html).not.toMatch(/score/i);
  });

  test("an analysis from before the checks (no evaluation) still renders, with the measured checks", () => {
    const html = renderToStaticMarkup(
      <CallQuality
        measured={measured}
        judged={null}
        judgedNote="Not judged: this call was analysed before these checks existed."
        followUps={null}
      />,
    );
    expect(html).toContain("Ended normally");
    expect(html).toContain(
      "Not judged: this call was analysed before these checks existed.",
    );
    expect(html).toContain("Not checked yet");
    expect(html).not.toContain("No promises found");
  });
});

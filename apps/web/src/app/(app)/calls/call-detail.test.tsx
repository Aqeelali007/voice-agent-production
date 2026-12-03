import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";

import { CallDetail } from "./call-detail";

const call = {
  id: "11111111-1111-4111-8111-111111111111",
  agentId: "agent-1",
  agent: "Front desk",
  version: 3,
  user: "Asha",
  channel: "browser",
  mode: "voice",
  status: "ended",
  outcome: "handoff",
  language: "en-IN",
  startedAt: new Date("2026-11-21T10:00:00Z"),
  endedAt: new Date("2026-11-21T10:03:30Z"),
  collected: { phone: "98480 12345", requirement: "Check delivery" },
  events: [
    { type: "heard", text: "Can I check my delivery?" },
    { type: "said", text: "Yes, let me check." },
  ],
  latency: [],
  summary: "The caller asked to check a delivery.",
  failureReason: null,
};

describe("call drawer detail", () => {
  test("presents outcome, summary, captured fields, transcript, and full call action", () => {
    const html = renderToStaticMarkup(
      <CallDetail call={call as Parameters<typeof CallDetail>[0]["call"]} />,
    );

    expect(html).toContain("Handed to a person");
    expect(html).toContain("3 min 30 s");
    expect(html).toContain("English");
    expect(html).toContain("The caller asked to check a delivery.");
    expect(html).toContain("Captured fields");
    expect(html).toContain("98480 12345");
    expect(html).toContain("Check delivery");
    expect(html).toContain("Caller");
    expect(html).toContain("Agent");
    expect(html).toContain(
      'href="/calls/11111111-1111-4111-8111-111111111111"',
    );
    expect(html).toContain("Open full call");
  });

  test("keeps unfinished, empty, and failure states explicit", () => {
    const html = renderToStaticMarkup(
      <CallDetail
        call={
          {
            ...call,
            status: "in_progress",
            outcome: null,
            startedAt: new Date(),
            endedAt: null,
            collected: {},
            events: [],
            summary: null,
            failureReason: "The voice runtime disconnected.",
          } as Parameters<typeof CallDetail>[0]["call"]
        }
      />,
    );

    expect(html).toContain("In progress");
    expect(html).toContain("The voice runtime disconnected.");
    expect(html).toContain("No summary for this call.");
    expect(html).toContain("Nothing was captured.");
    expect(html).toContain("reported its end yet.");
  });
});

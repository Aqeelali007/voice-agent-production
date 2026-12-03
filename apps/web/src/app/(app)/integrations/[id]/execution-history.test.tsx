import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";

import { ExecutionHistory } from "./execution-history";

const row = {
  id: "e1",
  startedAt: new Date("2026-12-01T10:00:00Z"),
  provider: "zoho_crm",
  actionId: "create_lead",
  status: "unknown" as const,
  durationMs: 40,
  retryCount: 1,
  providerReference: "crm-lead:9",
  diagnostic: "Not confirmed.",
  agentId: "a1",
  agentName: "Front desk",
  callId: null,
};

describe("ExecutionHistory", () => {
  test("shows status, links only what exists, and says when empty", () => {
    const html = renderToStaticMarkup(<ExecutionHistory rows={[row]} />);
    expect(html).toContain("Unknown outcome");
    expect(html).toContain('href="/agents/a1"');
    expect(html).toContain("Deleted call");
    expect(html).not.toContain("/calls/");
    expect(renderToStaticMarkup(<ExecutionHistory rows={[]} />)).toContain(
      "No actions have run yet.",
    );
  });
});

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";

import { STATUS_INFO } from "@/server/agents/lifecycle";

import { StatusBadge } from "./status-badge";

describe("StatusBadge", () => {
  test("uses the lifecycle label and exposes operational tone", () => {
    const html = renderToStaticMarkup(<StatusBadge status="ONLINE" />);

    expect(html).toContain(STATUS_INFO.ONLINE.label);
    expect(html).toContain('data-tone="good"');
    expect(html).toContain("data-slot");
  });

  test("keeps the lifecycle status text available to assistive technology", () => {
    const html = renderToStaticMarkup(
      <StatusBadge status="DEGRADED" aria-describedby="agent-health" />,
    );

    expect(html).toContain(STATUS_INFO.DEGRADED.label);
    expect(html).toContain('aria-describedby="agent-health"');
  });
});

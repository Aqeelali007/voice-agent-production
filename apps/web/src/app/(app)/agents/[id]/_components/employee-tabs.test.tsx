import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { EmployeeTabs } from "./employee-tabs";

const { usePathname } = vi.hoisted(() => ({ usePathname: vi.fn() }));

vi.mock("next/navigation", () => ({ usePathname }));

beforeEach(() => {
  usePathname.mockReturnValue("/agents/agent-1/flow");
});

describe("EmployeeTabs", () => {
  test("keeps all eight employee section URLs", () => {
    const html = renderToStaticMarkup(<EmployeeTabs agentId="agent-1" />);

    for (const href of [
      "/agents/agent-1",
      "/agents/agent-1/calls",
      "/agents/agent-1/flow",
      "/agents/agent-1/training",
      "/agents/agent-1/tools",
      "/agents/agent-1/outcomes",
      "/agents/agent-1/voice",
      "/agents/agent-1/settings",
    ]) {
      expect(html).toContain(`href="${href}"`);
    }
  });

  test("marks the call script tab active on /flow without changing exact overview semantics", () => {
    const flow = renderToStaticMarkup(<EmployeeTabs agentId="agent-1" />);

    expect(flow).toMatch(
      /aria-current="page"[^>]*href="\/agents\/agent-1\/flow"/,
    );
    expect(flow).not.toMatch(
      /aria-current="page"[^>]*href="\/agents\/agent-1"(?=[ >])/,
    );

    usePathname.mockReturnValue("/agents/agent-1");
    const overview = renderToStaticMarkup(<EmployeeTabs agentId="agent-1" />);
    expect(overview).toMatch(
      /aria-current="page"[^>]*href="\/agents\/agent-1"/,
    );
  });

  test("uses full-width mobile overflow geometry and comfortable targets", () => {
    const html = renderToStaticMarkup(<EmployeeTabs agentId="agent-1" />);

    expect(html).toContain("min-w-0");
    expect(html).toContain("max-w-full");
    expect(html).toContain("overflow-x-auto");
    expect(html).toContain("h-11");
  });
});

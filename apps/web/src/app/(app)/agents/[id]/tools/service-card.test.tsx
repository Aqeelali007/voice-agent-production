import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

import type { AgentService } from "@/server/agents/tools";

import { ServiceCard } from "./service-card";

vi.mock("./actions", () => ({
  attachServiceAction: vi.fn(),
  setServiceActionsAction: vi.fn(),
  setToolRoleAction: vi.fn(),
}));

const AGENT = "11111111-1111-4111-8111-111111111111";
const service = (over: Partial<AgentService> = {}): AgentService => ({
  provider: "google_calendar",
  name: "Google Calendar",
  description: "Appointments.",
  connectionId: "22222222-2222-4222-8222-222222222222",
  health: "ready",
  healthLabel: "Connected",
  ready: true,
  capabilities: [
    {
      toolId: "t1",
      role: "request" as const,
      roleSet: false,
      actionId: "check_availability",
      label: "Check availability",
      description: "Look for conflicts.",
      access: "read",
      confirms: false,
      enabled: true,
    },
    {
      toolId: "t2",
      role: "request" as const,
      roleSet: false,
      actionId: "cancel_event",
      label: "Cancel appointment",
      description: "Cancel one.",
      access: "write",
      confirms: true,
      enabled: true,
    },
  ],
  ...over,
});
const render = (s: AgentService) =>
  renderToStaticMarkup(<ServiceCard agentId={AGENT} service={s} canManage />);

describe("ServiceCard", () => {
  test("lists the service once with its capabilities as optional toggles", () => {
    const html = render(service());
    expect(html.match(/Google Calendar/g)).toHaveLength(2); // name + aria label
    expect(html).toContain("Check availability");
    expect(html).toContain("asks the caller to confirm");
    expect(html.match(/type="checkbox"/g)).toHaveLength(2);
    expect(html).not.toContain("Add to this agent");
    expect(html.match(/When should the agent use this\?/g)).toHaveLength(2);
    expect(html).toContain("Automatically after the call");
    expect(html).toContain("Usual choice"); // nothing chosen yet: the default shows
  });

  test("a service that isn't connected offers Connect for this agent, with no toggles", () => {
    const html = render(
      service({
        connectionId: null,
        health: "not_connected",
        healthLabel: "Not connected",
        ready: false,
        capabilities: service().capabilities.map((c) => ({
          ...c,
          enabled: false,
        })),
      }),
    );
    expect(html).toContain(
      `href="/integrations/connect/google_calendar?agent=${AGENT}"`,
    );
    expect(html).toContain("Not connected");
    expect(html).not.toContain('type="checkbox"');
  });

  test("a connected service not yet on this agent offers one button, not per-action ticking", () => {
    const html = render(
      service({
        capabilities: service().capabilities.map((c) => ({
          ...c,
          enabled: false,
        })),
      }),
    );
    expect(html).toContain("Add to this agent");
    expect(html).not.toContain('type="checkbox"');
  });

  test("a disconnected service says its actions can't run", () => {
    const html = render(
      service({
        health: "disconnected",
        healthLabel: "Disconnected",
        ready: false,
      }),
    );
    expect(html).toContain("Disconnected");
    expect(html).toContain("can&#x27;t run on calls");
    expect(html).toContain("Fix connection");
  });
});

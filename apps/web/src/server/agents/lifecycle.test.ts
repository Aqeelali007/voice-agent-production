import { describe, expect, test } from "vitest";

import {
  AGENT_EVENTS,
  AGENT_STATUSES,
  type AgentEvent,
  type AgentStatus,
  blockedReason,
  nextStatus,
} from "./lifecycle";

// Every allowed move, written out so a change to the lifecycle shows up as a diff here.
const ALLOWED: [AgentStatus, AgentEvent, AgentStatus][] = [
  ["DRAFT", "start_configuring", "CONFIGURING"],
  ["CONFIGURING", "draft_complete", "READY_FOR_REVIEW"],
  ["READY_FOR_REVIEW", "edit", "CONFIGURING"],
  ["FAILED", "edit", "CONFIGURING"],
  ["READY_FOR_REVIEW", "approve", "APPROVED"],
  ["OFFLINE", "approve", "APPROVED"],
  ["FAILED", "approve", "APPROVED"],
  ["APPROVED", "provision", "PROVISIONING"],
  ["PROVISIONING", "provisioned", "OFFLINE"],
  ["OFFLINE", "activate", "DEPLOYMENT_PENDING"],
  ["FAILED", "activate", "DEPLOYMENT_PENDING"],
  ["DEPLOYMENT_PENDING", "health_passed", "ONLINE"],
  ["DEGRADED", "health_passed", "ONLINE"],
  ["ONLINE", "health_degraded", "DEGRADED"],
  ["PROVISIONING", "failed", "FAILED"],
  ["DEPLOYMENT_PENDING", "failed", "FAILED"],
  ["DEGRADED", "failed", "FAILED"],
  ["ONLINE", "deactivate", "OFFLINE"],
  ["DEGRADED", "deactivate", "OFFLINE"],
  ["FAILED", "deactivate", "OFFLINE"],
  ["DRAFT", "archive", "ARCHIVED"],
  ["CONFIGURING", "archive", "ARCHIVED"],
  ["READY_FOR_REVIEW", "archive", "ARCHIVED"],
  ["APPROVED", "archive", "ARCHIVED"],
  ["OFFLINE", "archive", "ARCHIVED"],
  ["FAILED", "archive", "ARCHIVED"],
];

describe("agent lifecycle", () => {
  test.each(ALLOWED)("%s --%s--> %s", (from, event, to) => {
    expect(nextStatus(from, event)).toBe(to);
  });

  test("every other status/event pair is refused", () => {
    const allowed = new Set(ALLOWED.map(([from, event]) => `${from}:${event}`));
    for (const status of AGENT_STATUSES)
      for (const event of AGENT_EVENTS)
        if (!allowed.has(`${status}:${event}`))
          expect(
            nextStatus(status, event),
            `${status}:${event}`,
          ).toBeUndefined();
  });

  test("nothing reaches ONLINE except a passing health check", () => {
    for (const status of AGENT_STATUSES)
      for (const event of AGENT_EVENTS)
        if (nextStatus(status, event) === "ONLINE")
          expect(event).toBe("health_passed");
  });

  test("an online agent can't be deleted, and approval never makes it online", () => {
    expect(nextStatus("ONLINE", "archive")).toBeUndefined();
    expect(nextStatus("READY_FOR_REVIEW", "approve")).toBe("APPROVED");
    expect(nextStatus("APPROVED", "activate")).toBeUndefined();
    expect(nextStatus("ONLINE", "approve")).toBeUndefined(); // live calls stay on the deployed version
  });

  test("explains why an action is blocked", () => {
    expect(blockedReason("DRAFT", "activate")).toMatch(/approve/);
    expect(blockedReason("ONLINE", "archive")).toMatch(/offline/);
    expect(blockedReason("OFFLINE", "activate")).toBeUndefined();
    expect(blockedReason("DRAFT", "archive")).toBeUndefined();
  });
});

import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { duplicateAgentAction } from "@/app/(app)/agents/actions";
import { listAgents } from "@/server/agents/agents";
import { requireOrg } from "@/server/tenancy";

import { filterDirectory } from "./directory-filter";
import AgentsPage, { AgentDirectory } from "./page";

const scope = {
  organizationId: "org-test",
  userId: "user-test",
  role: "owner",
};

const agent = {
  id: "agent-1",
  name: "Front desk",
  type: "receptionist",
  description: "Answers incoming questions and routes each caller.",
  status: "ONLINE",
  statusReason: "Ready for live calls.",
  voice: "Maya",
  languages: ["English", "Hindi"],
  createdAt: new Date("2026-11-20T10:00:00Z"),
  calls: 12,
  lastCallAt: new Date("2026-11-21T09:00:00Z"),
};

vi.mock("@/app/(app)/agents/actions", () => ({
  duplicateAgentAction: vi.fn(),
}));
vi.mock("@/server/agents/agents", () => ({ listAgents: vi.fn() }));
vi.mock("@/server/tenancy", () => ({ requireOrg: vi.fn() }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireOrg).mockResolvedValue(scope);
  vi.mocked(listAgents).mockResolvedValue([agent] as Awaited<
    ReturnType<typeof listAgents>
  >);
});

describe("agents directory page", () => {
  test("stops before querying agents when organization authorization rejects", async () => {
    vi.mocked(requireOrg).mockRejectedValueOnce(new Error("unauthenticated"));

    await expect(AgentDirectory()).rejects.toThrow("unauthenticated");
    expect(listAgents).not.toHaveBeenCalled();
  });

  test("queries agents inside the required organization scope", async () => {
    await AgentDirectory();

    expect(requireOrg).toHaveBeenCalledOnce();
    expect(listAgents).toHaveBeenCalledWith(scope);
  });

  test("renders every agent field and preserves links and duplicate action", async () => {
    const originalBind = duplicateAgentAction.bind;
    const bind = vi.fn(() => vi.fn());
    Object.defineProperty(duplicateAgentAction, "bind", {
      configurable: true,
      value: bind,
    });

    try {
      const html = renderToStaticMarkup(await AgentDirectory());

      expect(html).toContain("Front desk");
      expect(html).toContain("Receptionist");
      expect(html).toContain(
        "Answers incoming questions and routes each caller.",
      );
      expect(html).toContain("Online");
      expect(html).toContain("Ready for live calls.");
      expect(html).toContain("Maya");
      expect(html).toContain("English, Hindi");
      expect(html).toContain("12 · last 21 Nov 2026");
      expect(html).toContain("20 Nov 2026");
      expect(html).toContain('href="/agents/agent-1"');
      expect(html).toContain('aria-label="Duplicate Front desk"');
      expect(html).toContain("<form");
      expect(bind).toHaveBeenCalledWith(null, "agent-1");
    } finally {
      Object.defineProperty(duplicateAgentAction, "bind", {
        configurable: true,
        value: originalBind,
      });
    }
  });

  test("keeps the create route and explanation in the empty state", async () => {
    vi.mocked(listAgents).mockResolvedValue([]);

    const html = renderToStaticMarkup(await AgentDirectory());

    expect(html).toContain("No AI employees yet");
    expect(html).toContain("Create one, describe what it should do");
    expect(html).toContain('href="/agents/new"');
  });

  test("uses directory semantics with distinct mobile and desktop geometry", async () => {
    const html = renderToStaticMarkup(await AgentDirectory());

    expect(html).toContain('aria-label="AI employee directory"');
    expect(html).toContain('role="list"');
    expect(html).toContain("lg:grid-cols-");
    expect(html).toContain("min-h-11");
    expect(html).toContain("pb-24");
  });

  test("offers search and a status filter with per-status counts", async () => {
    const html = renderToStaticMarkup(await AgentDirectory());

    expect(html).toContain('aria-label="Search AI employees"');
    expect(html).toContain('aria-label="Filter by status"');
    expect(html).toContain("All 1");
    expect(html).toContain("Online");
    expect(html).not.toContain("Archived");
  });

  test("filters by status group and every search word", () => {
    const items = [
      {
        id: "a",
        group: "online" as const,
        text: "front desk receptionist maya",
      },
      { id: "b", group: "setup" as const, text: "sales caller hindi" },
    ];

    expect(filterDirectory(items, "all", "").map((i) => i.id)).toEqual([
      "a",
      "b",
    ]);
    expect(filterDirectory(items, "setup", "").map((i) => i.id)).toEqual(["b"]);
    expect(
      filterDirectory(items, "all", " Front  MAYA ").map((i) => i.id),
    ).toEqual(["a"]);
    expect(filterDirectory(items, "online", "hindi")).toEqual([]);
  });

  test("keeps the page-level creation action and refined route shell", () => {
    const html = renderToStaticMarkup(<AgentsPage />);

    expect(html).toContain("AI employees");
    expect(html).toContain('href="/agents/new"');
    expect(html).toContain('aria-label="Loading AI employees"');
  });
});

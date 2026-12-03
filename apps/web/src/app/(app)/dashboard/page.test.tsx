import { Children, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { listAgents, overview } from "@/server/agents/agents";
import { callAnalytics } from "@/server/calls/analytics";
import { listCalls } from "@/server/calls/calls";
import { requireOrg } from "@/server/tenancy";

import Loading from "./loading";
import HomePage, { Home } from "./page";

const scope = {
  organizationId: "org-test",
  userId: "user-test",
  role: "owner",
};

vi.mock("@/server/tenancy", () => ({ requireOrg: vi.fn() }));
vi.mock("@/server/agents/agents", () => ({
  listAgents: vi.fn(),
  overview: vi.fn(),
}));
vi.mock("@/server/calls/analytics", () => ({ callAnalytics: vi.fn() }));
vi.mock("@/server/calls/calls", () => ({
  CALL_LIST_LIMIT: 100,
  listCalls: vi.fn(),
}));

const agent = {
  id: "agent-1",
  name: "Front desk",
  type: "receptionist",
  description: null,
  status: "ONLINE",
  statusReason: null,
  voice: "Maya",
  languages: ["English"],
  createdAt: new Date("2026-11-20T10:00:00Z"),
  calls: 3,
  lastCallAt: new Date("2026-11-21T09:00:00Z"),
};

const month = {
  calls: 8,
  totalSeconds: 725,
  successful: 6,
  failed: 2,
};

const activity = [
  {
    id: "event-1",
    action: "agent.activated",
    at: new Date("2026-11-21T10:30:00Z"),
    actor: "Aqeel",
    agent: "Front desk",
    agentId: "agent-1",
    agentStatus: "ONLINE",
  },
  {
    id: "event-2",
    action: "agent.archived",
    at: new Date("2026-11-20T10:30:00Z"),
    actor: "Aqeel",
    agent: "Old front desk",
    agentId: "agent-2",
    agentStatus: "ARCHIVED",
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireOrg).mockResolvedValue(scope);
  vi.mocked(listAgents).mockResolvedValue([agent] as Awaited<
    ReturnType<typeof listAgents>
  >);
  vi.mocked(overview).mockResolvedValue({
    counts: { total: 1, online: 1, offline: 0, setup: 0 },
    activity,
  } as Awaited<ReturnType<typeof overview>>);
  vi.mocked(listCalls).mockResolvedValue([{ channel: "phone" }] as Awaited<
    ReturnType<typeof listCalls>
  >);
  vi.mocked(callAnalytics).mockResolvedValue(
    month as Awaited<ReturnType<typeof callAnalytics>>,
  );
});

describe("dashboard home", () => {
  test("does not read dashboard data when the organization requirement rejects", async () => {
    vi.mocked(requireOrg).mockRejectedValueOnce(new Error("unauthenticated"));

    await expect(Home()).rejects.toThrow("unauthenticated");
    expect(listAgents).not.toHaveBeenCalled();
    expect(overview).not.toHaveBeenCalled();
    expect(listCalls).not.toHaveBeenCalled();
    expect(callAnalytics).not.toHaveBeenCalled();
  });

  test("preserves the organization-scoped data reads", async () => {
    await Home();

    expect(listAgents).toHaveBeenCalledWith(scope);
    expect(overview).toHaveBeenCalledWith(scope);
    expect(listCalls).toHaveBeenCalledWith(scope);
    expect(callAnalytics).toHaveBeenCalledWith(scope, { days: 30 });
  });

  test("renders real 30-day call metrics as an operational summary", async () => {
    const html = renderToStaticMarkup(await Home());

    expect(html).toContain("Calls in the last 30 days");
    expect(html).toContain("8");
    expect(html).toContain("12 min 5 s");
    expect(html).toContain("6");
    expect(html).toContain("2");
    expect(html).toContain("test calls included");
  });

  test("replaces fake chart previews with an honest first-call activation state", async () => {
    vi.mocked(listCalls).mockResolvedValue([{ channel: "browser" }] as Awaited<
      ReturnType<typeof listCalls>
    >);

    const html = renderToStaticMarkup(await Home());

    expect(html).toContain("Your first real call starts the report");
    expect(html).toContain("Nothing is estimated or generated");
    expect(html).not.toContain("blur-");
    expect(html).not.toContain("height:");
  });

  test("does not infer no phone calls from a truncated 100-row history", async () => {
    vi.mocked(listCalls).mockResolvedValue(
      Array.from({ length: 100 }, () => ({
        channel: "browser",
        matching: 101,
      })) as Awaited<ReturnType<typeof listCalls>>,
    );

    const html = renderToStaticMarkup(await Home());

    expect(html).toContain("Call history needs review");
    expect(html).toContain("Only the newest 100 conversations were reviewed");
    expect(html).toContain('href="/calls"');
    expect(html).not.toContain("Your first real call starts the report");
    expect(html).not.toContain("4 of 4 setup steps complete");
  });

  test("shows the overview counts as an operational status summary", async () => {
    vi.mocked(overview).mockResolvedValueOnce({
      counts: { total: 19, online: 13, offline: 4, setup: 2 },
      activity,
    } as Awaited<ReturnType<typeof overview>>);

    const html = renderToStaticMarkup(await Home());

    expect(html).toContain("Employee status");
    expect(html).toMatch(
      /Total<\/dt><dd[^>]*>19<\/dd>[\s\S]*Online<\/dt><dd[^>]*>13<\/dd>[\s\S]*Offline<\/dt><dd[^>]*>4<\/dd>[\s\S]*In setup<\/dt><dd[^>]*>2<\/dd>/,
    );
  });

  test("constrains presentation grids to the mobile viewport without clipping", async () => {
    vi.mocked(listCalls).mockResolvedValue([{ channel: "browser" }] as Awaited<
      ReturnType<typeof listCalls>
    >);

    const html = renderToStaticMarkup(await Home());

    expect(html).toContain('class="flex min-w-0 w-full flex-col gap-6 pb-16"');
    expect(html).toContain(
      'class="grid min-w-0 w-full grid-cols-1 items-start gap-6 lg:grid-cols-2"',
    );
    expect(html).not.toContain("overflow-x-hidden");
  });

  test("constrains the page container before presentation renders", () => {
    const page = HomePage() as ReactElement<{ children: ReactNode }>;
    const [, pageBody] = Children.toArray(page.props.children) as ReactElement<{
      children: ReactElement<{ className: string }>;
    }>[];
    const container = pageBody.props.children;

    expect(container.props.className.split(" ")).toEqual(
      expect.arrayContaining(["min-w-0", "w-full", "max-w-5xl"]),
    );
  });

  test("uses the same max-width geometry for the route loading state", () => {
    const html = renderToStaticMarkup(<Loading />);

    expect(html).toContain("max-w-5xl");
    expect(html).not.toContain("max-w-4xl");
  });

  test("keeps quick actions and archived activity semantics", async () => {
    const html = renderToStaticMarkup(await Home());

    expect(html).toContain('aria-labelledby="shortcuts"');
    for (const href of [
      "/agents/new",
      "/agents",
      "/calls",
      "/analytics",
      "/knowledge",
      "/integrations",
    ]) {
      expect(html).toContain(`href="${href}"`);
    }
    expect(html).toContain('href="/agents/agent-1"');
    expect(html).not.toContain('href="/agents/agent-2"');
    expect(html).toContain("Old front desk");
  });
});

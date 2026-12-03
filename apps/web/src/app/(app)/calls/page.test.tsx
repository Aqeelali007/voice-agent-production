import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { listAgents } from "@/server/agents/agents";
import { getCall, listCalls } from "@/server/calls/calls";
import { requireOrg } from "@/server/tenancy";

import { CallList } from "./page";

const navigation = vi.hoisted(() => ({
  searchParams: new URLSearchParams(),
}));

const scope = {
  organizationId: "org-test",
  userId: "user-test",
  role: "owner",
};

const call = {
  id: "11111111-1111-4111-8111-111111111111",
  agentId: "22222222-2222-4222-8222-222222222222",
  agent: "Front desk",
  version: 3,
  user: "Asha",
  channel: "phone",
  mode: "voice",
  status: "ended",
  outcome: "handoff",
  language: "en-IN",
  startedAt: new Date("2026-11-21T10:00:00Z"),
  endedAt: new Date("2026-11-21T10:03:00Z"),
  matching: 1,
};

vi.mock("@/server/tenancy", () => ({ requireOrg: vi.fn() }));
vi.mock("@/server/agents/agents", () => ({ listAgents: vi.fn() }));
vi.mock("@/server/calls/calls", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/calls/calls")>()),
  getCall: vi.fn(),
  listCalls: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/calls",
  useRouter: () => ({ replace: vi.fn() }),
  useSearchParams: () => navigation.searchParams,
}));

beforeEach(() => {
  vi.clearAllMocks();
  navigation.searchParams = new URLSearchParams();
  vi.mocked(requireOrg).mockResolvedValue(scope);
  vi.mocked(listAgents).mockResolvedValue([
    {
      id: "22222222-2222-4222-8222-222222222222",
      name: "Front desk",
    },
  ] as Awaited<ReturnType<typeof listAgents>>);
  vi.mocked(listCalls).mockResolvedValue([call] as Awaited<
    ReturnType<typeof listCalls>
  >);
  vi.mocked(getCall).mockResolvedValue(
    undefined as unknown as Awaited<ReturnType<typeof getCall>>,
  );
});

describe("calls page server data", () => {
  test("preserves authorization and organization-scoped call reads", async () => {
    await CallList({
      searchParams: Promise.resolve({
        agent: "22222222-2222-4222-8222-222222222222",
        days: "30",
      }),
    });

    expect(requireOrg).toHaveBeenCalledOnce();
    expect(listAgents).toHaveBeenCalledWith(scope);
    expect(listCalls).toHaveBeenCalledWith(
      scope,
      expect.objectContaining({
        agent: "22222222-2222-4222-8222-222222222222",
        days: 30,
      }),
    );
  });

  test("stops before reading calls or agents when authorization rejects", async () => {
    vi.mocked(requireOrg).mockRejectedValueOnce(new Error("unauthenticated"));

    await expect(
      CallList({ searchParams: Promise.resolve({}) }),
    ).rejects.toThrow("unauthenticated");
    expect(listAgents).not.toHaveBeenCalled();
    expect(listCalls).not.toHaveBeenCalled();
    expect(getCall).not.toHaveBeenCalled();
  });

  test("keeps hidden date, weekday, and hour drill-down filters in the form", async () => {
    const html = renderToStaticMarkup(
      await CallList({
        searchParams: Promise.resolve({
          date: "2026-11-20",
          weekday: "4",
          hour: "9",
          outcome: "handoff",
        }),
      }),
    );

    expect(html).toContain('type="hidden" name="date" value="2026-11-20"');
    expect(html).toContain('type="hidden" name="weekday" value="4"');
    expect(html).toContain('type="hidden" name="hour" value="9"');
    expect(listCalls).toHaveBeenCalledWith(
      scope,
      expect.objectContaining({ date: "2026-11-20", weekday: 4, hour: 9 }),
    );
  });

  test("keeps an archived selected agent as an enabled filter option", async () => {
    const archivedId = "33333333-3333-4333-8333-333333333333";
    vi.mocked(listAgents).mockResolvedValue([
      {
        id: "22222222-2222-4222-8222-222222222222",
        name: "Front desk",
      },
    ] as Awaited<ReturnType<typeof listAgents>>);
    vi.mocked(listCalls).mockResolvedValue([
      {
        ...call,
        agentId: archivedId,
        agent: "Archived support",
      },
    ] as Awaited<ReturnType<typeof listCalls>>);

    const html = renderToStaticMarkup(
      await CallList({
        searchParams: Promise.resolve({ agent: archivedId }),
      }),
    );

    expect(html).toContain(`value="${archivedId}" selected`);
    expect(html).toContain("Archived support");
    expect(html).not.toMatch(
      new RegExp(`<option[^>]*value="${archivedId}"[^>]*disabled`),
    );
  });

  test("keeps the selected UUID when archived agent history has no matching rows", async () => {
    const archivedId = "55555555-5555-4555-8555-555555555555";
    vi.mocked(listAgents).mockResolvedValue([]);
    vi.mocked(listCalls).mockResolvedValue([]);

    const html = renderToStaticMarkup(
      await CallList({
        searchParams: Promise.resolve({ agent: archivedId }),
      }),
    );

    expect(html).toContain(`value="${archivedId}" selected`);
    expect(html).toContain("Selected agent (archived or unavailable)");
  });

  test("renders compact metrics and the exact truncated result note", async () => {
    vi.mocked(listCalls).mockResolvedValue(
      Array.from({ length: 100 }, (_, index) => ({
        ...call,
        id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
        matching: 124,
      })) as Awaited<ReturnType<typeof listCalls>>,
    );

    const html = renderToStaticMarkup(
      await CallList({ searchParams: Promise.resolve({}) }),
    );

    expect(html).toContain("Calls in this view");
    expect(html).toContain("124");
    expect(html).toContain("Newest 100 loaded");
    expect(html).toContain("The newest 100 of 124 calls.");
    expect(html).not.toContain('class="text-2xl font-semibold"');
  });

  test("uses distinct no-result and empty-history states", async () => {
    vi.mocked(listCalls).mockResolvedValue([]);

    const noMatch = renderToStaticMarkup(
      await CallList({
        searchParams: Promise.resolve({ outcome: "failed" }),
      }),
    );
    const empty = renderToStaticMarkup(
      await CallList({ searchParams: Promise.resolve({}) }),
    );

    expect(noMatch).toContain("No calls match");
    expect(noMatch).toContain("Show all calls");
    expect(noMatch).not.toContain("Go to your agents");
    expect(empty).toContain("No calls yet");
    expect(empty).toContain("Go to your agents");
  });

  test("fetches a deep link only when it belongs to the filtered call list", async () => {
    const excludedCallId = "44444444-4444-4444-8444-444444444444";
    vi.mocked(getCall).mockResolvedValue({
      ...call,
      collected: {},
      events: [],
      latency: [],
      summary: null,
      failureReason: null,
    } as Awaited<ReturnType<typeof getCall>>);

    await CallList({
      searchParams: Promise.resolve({ call: call.id }),
    });
    expect(getCall).toHaveBeenCalledWith(scope, call.id);

    vi.clearAllMocks();
    vi.mocked(requireOrg).mockResolvedValue(scope);
    vi.mocked(listAgents).mockResolvedValue([]);
    vi.mocked(listCalls).mockResolvedValue([call] as Awaited<
      ReturnType<typeof listCalls>
    >);
    navigation.searchParams = new URLSearchParams(`call=${excludedCallId}`);

    const html = renderToStaticMarkup(
      await CallList({
        searchParams: Promise.resolve({
          call: excludedCallId,
          outcome: "failed",
        }),
      }),
    );

    expect(getCall).not.toHaveBeenCalled();
    expect(html).toContain(
      "This call isn&#x27;t in your current call view, workspace, or it was deleted.",
    );
    expect(html).not.toContain("Handed to a person · Front desk");
  });

  test("does not fetch a selected call when the filtered list is empty", async () => {
    vi.clearAllMocks();
    vi.mocked(requireOrg).mockResolvedValue(scope);
    vi.mocked(listAgents).mockResolvedValue([]);
    vi.mocked(listCalls).mockResolvedValue([]);

    const html = renderToStaticMarkup(
      await CallList({
        searchParams: Promise.resolve({ call: call.id }),
      }),
    );
    expect(getCall).not.toHaveBeenCalled();
    expect(html).toContain(
      "This call isn&#x27;t in your current call view, workspace, or it was deleted.",
    );
  });
});

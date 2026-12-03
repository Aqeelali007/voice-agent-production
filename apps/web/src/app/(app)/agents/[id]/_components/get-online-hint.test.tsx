import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { getAgent } from "@/server/agents/agents";
import { reviewDraft } from "@/server/agents/approval";
import { requireOrg } from "@/server/tenancy";

import { GetOnlineHintContent } from "./get-online-hint";

vi.mock("@/server/agents/agents", () => ({ getAgent: vi.fn() }));
vi.mock("@/server/agents/approval", () => ({
  live: vi.fn((status: string) => ["ONLINE", "DEGRADED"].includes(status)),
  reviewDraft: vi.fn(),
}));
vi.mock("@/server/tenancy", () => ({ requireOrg: vi.fn() }));

const agentId = "11111111-1111-4111-8111-111111111111";

function setUp(status: string, problems: { part: string; text: string }[]) {
  vi.mocked(getAgent).mockResolvedValue({ agent: { status } } as Awaited<
    ReturnType<typeof getAgent>
  >);
  vi.mocked(reviewDraft).mockResolvedValue({ problems } as Awaited<
    ReturnType<typeof reviewDraft>
  >);
}

async function render(part: "voice" | "flow" | "tools" | "knowledge") {
  const node = await GetOnlineHintContent({ agentId, part });
  return node ? renderToStaticMarkup(node) : "";
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireOrg).mockResolvedValue({
    organizationId: "org-test",
    userId: "user-test",
    role: "owner",
  });
});

describe("get online hint", () => {
  const problems = [
    { part: "voice", text: "That voice isn't in the voice library." },
    { part: "flow", text: "The Booking step has no question." },
  ];

  test("shows only its own part's problems, how to fix them and the way back", async () => {
    setUp("OFFLINE", problems);

    const html = await render("voice");

    expect(html).toContain("To put this agent online:");
    expect(html).toContain("That voice isn&#x27;t in the voice library.");
    expect(html).not.toContain("The Booking step has no question.");
    expect(html).toContain("Choose a voice and settings below, then save.");
    expect(html).toContain(`href="/agents/${agentId}"`);
    expect(html).toContain("Back to the checklist");
  });

  test("renders nothing when its part has no problems", async () => {
    setUp("OFFLINE", problems);
    expect(await render("tools")).toBe("");
  });

  test("renders nothing for a live agent", async () => {
    setUp("ONLINE", problems);
    expect(await render("voice")).toBe("");
    expect(reviewDraft).not.toHaveBeenCalled();
  });

  test("renders nothing before the agent is designed or when it's missing", async () => {
    setUp("DRAFT", []);
    vi.mocked(reviewDraft).mockResolvedValue(undefined);
    expect(await render("flow")).toBe("");

    vi.mocked(getAgent).mockResolvedValue(undefined);
    expect(await render("flow")).toBe("");
  });
});

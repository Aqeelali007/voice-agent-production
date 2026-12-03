import { readFileSync } from "node:fs";

import { AgentSpec } from "@voice/agent-config";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { getAgent } from "@/server/agents/agents";
import { reviewDraft } from "@/server/agents/approval";
import { requireOrg } from "@/server/tenancy";

import { Flow } from "./page";

const id = "11111111-1111-4111-8111-111111111111";
const scope = {
  organizationId: "org-test",
  userId: "user-test",
  role: "owner",
};

vi.mock("@/app/(app)/agents/[id]/flow/actions", () => ({
  saveFlowAction: vi.fn(),
}));
vi.mock("@/server/agents/agents", () => ({ getAgent: vi.fn() }));
vi.mock("@/server/agents/approval", () => ({ reviewDraft: vi.fn() }));
vi.mock("@/server/tenancy", () => ({ requireOrg: vi.fn() }));

const spec = () =>
  AgentSpec.parse(
    JSON.parse(
      readFileSync(
        new URL(
          "../../../../../../../../../packages/agent-config/fixtures/spec/valid/minimal-receptionist-hindi.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ),
  );

async function render(
  designed: AgentSpec | null,
  problems: { part: string; text: string }[] = [],
) {
  vi.mocked(getAgent).mockResolvedValue({ spec: designed } as Awaited<
    ReturnType<typeof getAgent>
  >);
  vi.mocked(reviewDraft).mockResolvedValue(
    (designed ? { problems } : undefined) as Awaited<
      ReturnType<typeof reviewDraft>
    >,
  );
  return renderToStaticMarkup(await Flow({ params: Promise.resolve({ id }) }));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireOrg).mockResolvedValue(scope);
});

describe("call script page", () => {
  test("not designed yet: points to creating an agent, not the builder", async () => {
    const html = await render(null);

    expect(html).toContain("No call script yet");
    expect(html).toContain("generated when the agent is created");
    expect(html).toContain('href="/agents/new"');
    expect(html).not.toContain("/builder");
    expect(html).not.toContain("Finish your call script");
  });

  test("the next step after a ready script comes from the draft's other problems", async () => {
    const voice = await render(spec(), [
      { part: "voice", text: "Choose a voice." },
      { part: "runtime", text: "Set up the runtime." },
    ]);
    expect(voice).toContain(`href="/agents/${id}/voice"`);
    expect(voice).toContain("The voice still needs attention: Choose a voice.");

    const rest = await render(spec(), [
      { part: "runtime", text: "Set up the runtime." },
    ]);
    expect(rest).toContain("Next: rehearse in the test console");

    const none = await render(spec());
    expect(none).toContain("Next: review and approve");
    expect(none).toContain("Script is ready");
    expect(reviewDraft).toHaveBeenCalledWith(scope, expect.anything());
  });

  test("the generic get-online hint isn't on this page; the guide is", async () => {
    const html = await render(spec(), [
      { part: "flow", text: "Write the greeting." },
    ]);
    expect(html).not.toContain("To put this agent online");
    expect(html).toContain("Finish your call script");
  });
});

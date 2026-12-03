import { readFileSync } from "node:fs";

import type { AgentSpec } from "@voice/agent-config";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, test, vi } from "vitest";

import {
  activateAgentAction,
  deactivateAgentAction,
} from "@/app/(app)/agents/actions";
import { getAgent } from "@/server/agents/agents";
import { live, reviewDraft } from "@/server/agents/approval";
import { requireOrg } from "@/server/tenancy";

import { Overview } from "./page";

const id = "11111111-1111-4111-8111-111111111111";
const scope = {
  organizationId: "org-test",
  userId: "user-test",
  role: "owner",
};

vi.mock("@/app/(app)/agents/actions", () => ({
  activateAgentAction: vi.fn(),
  deactivateAgentAction: vi.fn(),
  checkHealthAction: vi.fn(),
}));
vi.mock("@/app/(app)/agents/[id]/health-check", () => ({
  HealthCheck: () => <button>Check health</button>,
}));
vi.mock("@/components/confirm-button", () => ({
  ConfirmButton: ({ label }: { label: string }) => <button>{label}</button>,
}));
vi.mock("@/server/agents/agents", () => ({ getAgent: vi.fn() }));
vi.mock("@/server/agents/approval", () => ({
  live: vi.fn((status: string) => ["ONLINE", "DEGRADED"].includes(status)),
  reviewDraft: vi.fn(),
  phoneAgentProblem: vi.fn(),
}));
vi.mock("@/server/tenancy", () => ({ requireOrg: vi.fn() }));

function found(status: "OFFLINE" | "ONLINE"): {
  agent: Record<string, unknown> & { draftVersionId: string };
  versions: {
    id: string;
    number: number;
    state: string;
    spec: AgentSpec | null;
  }[];
  spec: AgentSpec | null;
  voice: null;
  languages: string[];
} {
  return {
    agent: {
      id,
      name: "Front desk",
      status,
      statusReason: null,
      createdAt: new Date("2026-11-20T10:00:00Z"),
      draftVersionId: "version-1",
      deployedVersionId: "version-1",
    },
    versions: [
      {
        id: "version-1",
        number: 3,
        state: "approved",
        spec: null,
      },
    ],
    spec: null,
    voice: null,
    languages: [],
  };
}

const fixture = (): AgentSpec =>
  JSON.parse(
    readFileSync(
      new URL(
        "../../../../../../../../packages/agent-config/fixtures/spec/valid/gas-support-telugu.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );

/** A generated draft (version 4) on top of the approved version 3, with these approval problems. */
function designed(
  problems: { part: string; text: string }[],
  has: { knowledge?: boolean; tools?: boolean } = {},
) {
  const spec = fixture();
  spec.knowledge_sources = has.knowledge
    ? [{ document_id: "22222222-2222-4222-8222-222222222222" }]
    : [];
  if (!has.tools) spec.tools = [];
  else if (spec.tools.length === 0) throw new Error("fixture has no tools");
  const data = found("OFFLINE");
  data.agent.draftVersionId = "version-4";
  data.versions.push({ id: "version-4", number: 4, state: "draft", spec });
  data.spec = spec;
  vi.mocked(getAgent).mockResolvedValue(
    data as Awaited<ReturnType<typeof getAgent>>,
  );
  vi.mocked(reviewDraft).mockResolvedValue({ spec, problems } as Awaited<
    ReturnType<typeof reviewDraft>
  >);
}

/** Just the "Get online" list. */
const checklist = (html: string) =>
  html.match(/<ol aria-labelledby="get-online"[\s\S]*?<\/ol>/)?.[0] ?? "";

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireOrg).mockResolvedValue(scope);
  vi.mocked(getAgent).mockResolvedValue(
    found("OFFLINE") as Awaited<ReturnType<typeof getAgent>>,
  );
  vi.mocked(reviewDraft).mockResolvedValue(undefined);
});

describe("agent overview data and actions", () => {
  test("keeps data reads scoped and preserves blocked-state facts", async () => {
    const html = renderToStaticMarkup(
      await Overview({ params: Promise.resolve({ id }) }),
    );

    expect(requireOrg).toHaveBeenCalledOnce();
    expect(getAgent).toHaveBeenCalledWith(scope, id);
    expect(reviewDraft).toHaveBeenCalledWith(
      scope,
      expect.objectContaining({ agent: expect.objectContaining({ id }) }),
    );
    expect(html).toContain("Version 3 is in use.");
    expect(html).toContain("Go online…");
    expect(live).toHaveBeenCalledWith("OFFLINE");
  });

  test("preserves the activate action binding for an approved offline employee", async () => {
    const originalBind = activateAgentAction.bind;
    const bind = vi.fn(() => vi.fn());
    Object.defineProperty(activateAgentAction, "bind", {
      configurable: true,
      value: bind,
    });

    try {
      renderToStaticMarkup(await Overview({ params: Promise.resolve({ id }) }));
      expect(bind).toHaveBeenCalledWith(null, id);
    } finally {
      Object.defineProperty(activateAgentAction, "bind", {
        configurable: true,
        value: originalBind,
      });
    }
  });

  test("keeps approval incomplete for a newer draft while showing the deployed version", async () => {
    designed([]);

    const html = renderToStaticMarkup(
      await Overview({ params: Promise.resolve({ id }) }),
    );

    expect(html).toContain("Version 3 is in use.");
    expect(html).toMatch(
      /Approve a version[\s\S]*?, to do<\/span>[\s\S]*Every part checks out[\s\S]*Review: Approve a version/,
    );
  });

  test("before it's generated, every row waits and none is an action", async () => {
    const page = renderToStaticMarkup(
      await Overview({ params: Promise.resolve({ id }) }),
    );
    const html = checklist(page);

    expect(html).not.toContain("/builder");
    expect(html.match(/<a /g)).toBeNull();
    expect(
      html.match(/Waiting for the employee to be generated/g),
    ).toHaveLength(
      6, // call script, voice, optional knowledge, runtime, approve, go online
    );
    expect(html).toContain(
      'Add knowledge (optional)<span class="sr-only">, optional',
    );
    expect(html).not.toContain("Connect actions");
    expect(page).toContain("0 of 6 ready");
  });

  test("lists each part's problems verbatim with a link to where it's fixed", async () => {
    designed(
      [
        { part: "flow", text: "The Booking step has no question." },
        { part: "flow", text: "The Goodbye step is unreachable." },
        { part: "voice", text: "That voice isn't in the voice library." },
        { part: "knowledge", text: "“prices.pdf” isn't ready to search yet." },
        {
          part: "tools",
          text: "“Book slot” isn't connected to an integration.",
        },
      ],
      { knowledge: true, tools: true },
    );

    const page = renderToStaticMarkup(
      await Overview({ params: Promise.resolve({ id }) }),
    );
    const html = checklist(page);

    for (const [action, label, path, text] of [
      [
        "Open Call script",
        "Finish the call script",
        "flow",
        "The Booking step has no question. (and 1 more)",
      ],
      [
        "Open Voice",
        "Choose a voice",
        "voice",
        "That voice isn&#x27;t in the voice library.",
      ],
      [
        "Open Training",
        "Documents ready",
        "training",
        "“prices.pdf” isn&#x27;t ready to search yet.",
      ],
      [
        "Open Actions",
        "Connect actions",
        "tools",
        "“Book slot” isn&#x27;t connected to an integration.",
      ],
    ]) {
      expect(html).toMatch(
        new RegExp(
          `${label}<span class="sr-only">, to do</span>[^<]*<span[^>]*>${escapeRe(text)}</span>`,
        ),
      );
      expect(html).toContain(`href="/agents/${id}/${path}"`);
      expect(html).toContain(`aria-label="${action}: ${label}"`);
    }
    expect(html).toContain('Voice runtime set up<span class="sr-only">, done');
    expect(html).toContain("Fix the items above, then approve the draft.");
    expect(html).not.toContain("Add knowledge (optional)");
    expect(page).toContain("2 of 8 ready");
  });

  test("shows the runtime setup as guidance without a link", async () => {
    designed([
      { part: "runtime", text: "Talking to agents needs RUNTIME_SECRET." },
    ]);

    const html = checklist(
      renderToStaticMarkup(await Overview({ params: Promise.resolve({ id }) })),
    );

    expect(html).toMatch(
      /Voice runtime set up<span class="sr-only">, to do<\/span><span[^>]*>Talking to agents needs RUNTIME_SECRET.<\/span><\/span><\/li>/,
    );
  });

  test("all set once every required part is done and it's live", async () => {
    vi.mocked(getAgent).mockResolvedValue(
      found("ONLINE") as Awaited<ReturnType<typeof getAgent>>,
    );
    vi.mocked(reviewDraft).mockResolvedValue({
      problems: [{ part: "design", text: "Version 3 is approved already." }],
    } as Awaited<ReturnType<typeof reviewDraft>>);

    const html = renderToStaticMarkup(
      await Overview({ params: Promise.resolve({ id }) }),
    );

    expect(html).toContain("All set: it&#x27;s online and taking calls.");
    expect(html).not.toContain('aria-labelledby="get-online"');
    expect(html).toContain("6 of 6 ready");
  });

  test("preserves health checks and deactivate action for a live employee", async () => {
    vi.mocked(getAgent).mockResolvedValue(
      found("ONLINE") as Awaited<ReturnType<typeof getAgent>>,
    );
    const originalBind = deactivateAgentAction.bind;
    const bind = vi.fn(() => vi.fn());
    Object.defineProperty(deactivateAgentAction, "bind", {
      configurable: true,
      value: bind,
    });

    try {
      const html = renderToStaticMarkup(
        await Overview({ params: Promise.resolve({ id }) }),
      );
      expect(html).toContain("Check health");
      expect(html).toContain("Take offline…");
      expect(html).not.toContain("already online");
      expect(bind).toHaveBeenCalledWith(null, id);
    } finally {
      Object.defineProperty(deactivateAgentAction, "bind", {
        configurable: true,
        value: originalBind,
      });
    }
  });
});

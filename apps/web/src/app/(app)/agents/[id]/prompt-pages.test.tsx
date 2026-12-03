import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import type { AgentSpec } from "@voice/agent-config";
import { eq } from "drizzle-orm";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { Training } from "@/app/(app)/agents/[id]/(employee)/training/page";
import { Review } from "@/app/(app)/agents/[id]/review/page";
import { db } from "@/db";
import { agents, agentVersions, users } from "@/db/schema";
import { createAgent, insertAgent } from "@/server/agents/agents";
import { startingOrganization } from "@/server/organizations";
import { type OrgScope, requireOrg, withOrg } from "@/server/tenancy";

// What an agent's pages show about its prompt and its setup, from the test database. Only the session is
// simulated. Parts of a page that load on their own are left out of it.
vi.mock("next/cache", () => ({ refresh: vi.fn(), revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("not found");
  },
  redirect: vi.fn(),
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock("@/server/tenancy", async (original) => ({
  ...(await original<typeof import("@/server/tenancy")>()),
  requireOrg: vi.fn(),
}));
vi.mock("@/app/(app)/agents/[id]/_components/get-online-hint", () => ({
  GetOnlineHint: () => null,
}));

const fixture = (name: string): AgentSpec =>
  JSON.parse(
    readFileSync(
      new URL(
        `../../../../../../../packages/agent-config/fixtures/spec/valid/${name}.json`,
        import.meta.url,
      ),
      "utf8",
    ),
  );

const PROMPT =
  "## Role\nYou take gas orders.\n\n## Business details\n- <b>మా</b> office 9 to 6.";
const spec = (over: Partial<AgentSpec> = {}): AgentSpec => ({
  ...fixture("gas-support-telugu"),
  ...over,
});

let scope: OrgScope;
const agentWith = (design: AgentSpec) =>
  withOrg(scope.organizationId, (tx) =>
    insertAgent(tx, scope, { name: "Gas helpline" }, design, [
      "agent.created",
      {},
    ]),
  );
const html = async (page: Promise<unknown>) =>
  renderToStaticMarkup((await page) as ReactElement).replaceAll("&#x27;", "'");
const at = (id: string) => ({ params: Promise.resolve({ id }) });

beforeEach(async () => {
  const [user] = await db
    .insert(users)
    .values({ name: "Asha", email: `${randomUUID()}@example.com` })
    .returning({ id: users.id });
  scope = { userId: user!.id, ...(await startingOrganization(user!.id)) };
  vi.mocked(requireOrg).mockResolvedValue(scope);
});

describe("the review page", () => {
  test("shows the whole prompt as text with its line breaks, the added rules, and what the prompt replaces", async () => {
    const id = await agentWith(
      spec({
        prompt: PROMPT,
        guardrails: ["Never quote a price."],
        escalation_rules: [],
      }),
    );
    const page = await html(Review(at(id)));
    const shown = /<p class="([^"]*)">(## Role[^<]*)<\/p>/.exec(page)!;
    expect(shown[1]).toContain("whitespace-pre-wrap");
    expect(shown[1]).toContain("wrap-break-word");
    expect(shown[2]!.replaceAll("&lt;", "<").replaceAll("&gt;", ">")).toBe(
      PROMPT,
    );
    expect(page).toContain("Never quote a price.");
    expect(page).toContain("None besides its prompt"); // for handing over
    expect(page).toContain("On calls it follows its prompt instead.");
    expect(page).toContain(`href="/agents/${id}/training"`);
  });

  test("an agent without a prompt reads as before", async () => {
    const page = await html(Review(at(await agentWith(spec()))));
    expect(page).not.toContain(">Prompt<");
    expect(page).not.toContain("its prompt");
    expect(page).toContain("Who it is and what it's for.");
    expect(page).toContain("What it must never do, when it hands over");
  });

  test("compares the prompt with the version in use, line by line", async () => {
    const id = await agentWith(spec({ prompt: PROMPT }));
    await withOrg(scope.organizationId, async (tx) => {
      const [v1] = await tx
        .update(agentVersions)
        .set({
          state: "approved",
          specHash: "hash",
          approvedBy: scope.userId,
          approvedAt: new Date(),
        })
        .where(eq(agentVersions.agentId, id))
        .returning();
      const [v2] = await tx
        .insert(agentVersions)
        .values({
          organizationId: scope.organizationId,
          agentId: id,
          number: 2,
          spec: spec({ prompt: PROMPT.replace("9 to 6", "10 to 5") }),
          createdBy: scope.userId,
        })
        .returning();
      await tx
        .update(agents)
        .set({ deployedVersionId: v1!.id, draftVersionId: v2!.id })
        .where(eq(agents.id, id));
    });
    const page = await html(Review(at(id)));
    expect(page).toContain(
      "Prompt (Business details) removed: “- &lt;b&gt;మా&lt;/b&gt; office 9 to 6.”",
    );
    expect(page).toContain(
      "Prompt (Business details) added: “- &lt;b&gt;మా&lt;/b&gt; office 10 to 5.”",
    );
  });
});

describe("Training", () => {
  test("shows the prompt in its editor only for an agent that has one", async () => {
    const page = await html(
      Training(at(await agentWith(spec({ prompt: PROMPT })))),
    );
    expect(page).toMatch(/<label[^>]* for="agent-prompt">Agent prompt</);
    expect(page).toContain("You take gas orders.");
    expect(page).toContain(`${PROMPT.length} of 12,000 characters`);
    expect(page).toMatch(/<button[^>]*disabled=""[^>]*>Save prompt/);
    expect(page).not.toContain("Restore AI version");
    expect(page).toContain("prompt and built-in rules");
    expect(page).toContain("Save rules");

    for (const id of [await agentWith(spec()), await createAgent(scope)]) {
      const without = await html(Training(at(id)));
      expect(without).not.toContain("agent-prompt");
      expect(without).not.toContain("Save prompt");
    }
  });
});

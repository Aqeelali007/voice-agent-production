import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import type { AgentSpec } from "@voice/agent-config";
import { and, eq } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

import {
  saveAgentPromptAction,
  saveRulesAction,
} from "@/app/(app)/agents/[id]/training/actions";
import { PromptForm } from "@/app/(app)/agents/[id]/training/prompt-form";
import { RulesEditor } from "@/app/(app)/agents/[id]/training/rules-editor";
import { db } from "@/db";
import { agentVersions, auditLogs, users } from "@/db/schema";
import { LONGEST_PROMPT } from "@/lib/creation";
import { LONGEST_RULE, MOST_RULES } from "@/lib/rules";
import { createAgent, getAgent } from "@/server/agents/agents";
import { startingOrganization } from "@/server/organizations";
import { type OrgScope, requireOrg, withOrg } from "@/server/tenancy";

// The Training tab's rules action with the session stubbed: the workspace comes from the session, never the page.
vi.mock("next/cache", () => ({ refresh: vi.fn(), revalidatePath: vi.fn() }));
vi.mock("@/server/tenancy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/tenancy")>()),
  requireOrg: vi.fn(),
}));

const spec = (): AgentSpec =>
  JSON.parse(
    readFileSync(
      new URL(
        "../../../../../../../../packages/agent-config/fixtures/spec/valid/gas-support-telugu.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );

async function signIn() {
  const [user] = await db
    .insert(users)
    .values({ name: "Asha", email: `${randomUUID()}@example.com` })
    .returning({ id: users.id });
  const scope: OrgScope = {
    userId: user!.id,
    ...(await startingOrganization(user!.id)),
  };
  vi.mocked(requireOrg).mockResolvedValue(scope);
  return scope;
}

/** A signed-in workspace with one designed agent. */
async function designed(design = spec()) {
  const scope = await signIn();
  const agentId = await createAgent(scope);
  const versionId = (await getAgent(scope, agentId))!.versions[0]!.id;
  await withOrg(scope.organizationId, (tx) =>
    tx
      .update(agentVersions)
      .set({ spec: design })
      .where(eq(agentVersions.id, versionId)),
  );
  return { scope, agentId, versionId };
}

const draftSpec = async (scope: OrgScope, id: string) =>
  (await getAgent(scope, id))!.spec!;

/** Saves rules edited from the fixture's, as an up-to-date page does. */
const saveRules = (agentId: string, rules: unknown) =>
  saveRulesAction(agentId, rules, spec().guardrails);

describe("saveRulesAction", () => {
  test("rules saved somewhere else since are kept and returned, and can then be replaced", async () => {
    const { scope, agentId } = await designed();
    const from = spec().guardrails;
    await saveRulesAction(agentId, ["Theirs."], from);
    expect(await saveRulesAction(agentId, ["Mine."], from)).toEqual({
      error: "Not saved: the rules were changed somewhere else.",
      newer: ["Theirs."],
    });
    expect((await draftSpec(scope, agentId)).guardrails).toEqual(["Theirs."]);
    expect(
      (await saveRulesAction(agentId, ["Mine."], ["Theirs."])).rules,
    ).toEqual(["Mine."]);
  });

  test("the order of the rules counts, and a page that doesn't say what it started from is refused", async () => {
    const { agentId } = await designed();
    await saveRulesAction(agentId, ["A.", "B."], spec().guardrails);
    for (const from of [["B.", "A."], ["A."], undefined, "A.", null])
      expect((await saveRulesAction(agentId, ["C."], from)).newer).toEqual([
        "A.",
        "B.",
      ]);
  });

  test("replaces the draft's rules, trimmed and without empty rows, and nothing else", async () => {
    const { scope, agentId } = await designed();
    const outcome = await saveRules(agentId, [
      "  Never promise a delivery time.  ",
      "",
      "   ",
      "Always confirm the address.",
    ]);
    expect(outcome.error).toBeUndefined();
    expect(outcome.rules).toEqual([
      "Never promise a delivery time.",
      "Always confirm the address.",
    ]);
    const after = await draftSpec(scope, agentId);
    expect(after.guardrails).toEqual(outcome.rules);
    expect({ ...after, guardrails: [] }).toEqual({ ...spec(), guardrails: [] });

    const [entry] = await withOrg(scope.organizationId, (tx) =>
      tx
        .select()
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.targetId, agentId),
            eq(auditLogs.action, "agent.rules_changed"),
          ),
        ),
    );
    expect(entry?.actorId).toBe(scope.userId);
  });

  test("all rules can be removed", async () => {
    const { scope, agentId } = await designed();
    expect((await saveRules(agentId, ["", " "])).rules).toEqual([]);
    expect((await draftSpec(scope, agentId)).guardrails).toEqual([]);
  });

  test("refuses too many rules, a rule too long and input that isn't rules, in plain words", async () => {
    const { scope, agentId } = await designed();
    const before = (await draftSpec(scope, agentId)).guardrails;
    const tooMany = await saveRules(
      agentId,
      Array.from({ length: MOST_RULES + 1 }, (_, i) => `Rule ${i}`),
    );
    expect(tooMany.error).toBe(`Not saved: at most ${MOST_RULES} rules.`);
    const tooLong = await saveRules(agentId, ["x".repeat(LONGEST_RULE + 1)]);
    expect(tooLong.error).toBe(
      `Not saved: keep each rule under ${LONGEST_RULE} characters.`,
    );
    for (const bad of ["a rule", [1], null, { 0: "x" }])
      expect((await saveRules(agentId, bad)).error).toBe(
        "Not saved: the rules aren't valid.",
      );
    // Exactly at the limits is fine.
    expect(
      (
        await saveRules(
          agentId,
          Array.from({ length: MOST_RULES }, () => "x".repeat(LONGEST_RULE)),
        )
      ).error,
    ).toBeUndefined();
    expect(before).toEqual(spec().guardrails);
  });

  test("another workspace's agent is refused and unchanged", async () => {
    const { scope, agentId } = await designed();
    await signIn(); // someone else's session
    expect(await saveRules(agentId, ["Mine now."])).toEqual({
      error: "This agent doesn't exist.",
    });
    expect((await draftSpec(scope, agentId)).guardrails).toEqual(
      spec().guardrails,
    );
    expect(await saveRules("not-an-id", ["x"])).toEqual({
      error: "This agent doesn't exist.",
    });
  });

  test("an agent without a design is refused", async () => {
    const scope = await signIn();
    const agentId = await createAgent(scope);
    expect((await saveRules(agentId, ["x"])).error).toBe(
      "Generate the agent with the builder first.",
    );
  });

  test("an approved version stays as it was; the rules go into a new draft", async () => {
    const { scope, agentId, versionId } = await designed();
    await withOrg(scope.organizationId, (tx) =>
      tx
        .update(agentVersions)
        .set({
          state: "approved",
          specHash: "hash",
          approvedBy: scope.userId,
          approvedAt: new Date(),
        })
        .where(eq(agentVersions.id, versionId)),
    );
    expect((await saveRules(agentId, ["Speak slowly."])).error).toBeUndefined();
    const agent = (await getAgent(scope, agentId))!;
    expect(agent.spec!.guardrails).toEqual(["Speak slowly."]);
    const approved = agent.versions.find((v) => v.id === versionId)!;
    expect(approved.state).toBe("approved");
    expect(approved.spec!.guardrails).toEqual(spec().guardrails);
    expect(agent.versions.find((v) => v.state === "draft")?.number).toBe(2);
  });
});

describe("the same save sent again, after a reply that never arrived", () => {
  const versionsOf = async (scope: OrgScope, id: string) =>
    (await getAgent(scope, id))!.versions;
  const changesTo = (scope: OrgScope, id: string) =>
    withOrg(scope.organizationId, (tx) =>
      tx.select().from(auditLogs).where(eq(auditLogs.targetId, id)),
    );

  test("it succeeds without saving again, even if its version has been approved since", async () => {
    const { scope, agentId, versionId } = await designed({
      ...spec(),
      prompt: "Old",
    });
    const save = async () => [
      await saveRulesAction(agentId, [" New rule. "], spec().guardrails),
      await saveAgentPromptAction(agentId, " New ", "Old"),
    ];
    const first = await save();
    expect(first).toEqual([
      { problems: 0, rules: ["New rule."] },
      { problems: 0, prompt: "New" },
    ]);
    await withOrg(scope.organizationId, (tx) =>
      tx
        .update(agentVersions)
        .set({
          state: "approved",
          specHash: "hash",
          approvedBy: scope.userId,
          approvedAt: new Date(),
        })
        .where(eq(agentVersions.id, versionId)),
    );
    const before = [
      await versionsOf(scope, agentId),
      await changesTo(scope, agentId),
    ];
    expect(await save()).toEqual(first);
    expect([
      await versionsOf(scope, agentId),
      await changesTo(scope, agentId),
    ]).toEqual(before);
  });
});

describe("saveAgentPromptAction", () => {
  const withPrompt = () => designed({ ...spec(), prompt: "Old" });

  test("saves the exact prompt to the draft and nothing else", async () => {
    const { scope, agentId } = await withPrompt();
    const text = "## Role\nమీరు orders తీసుకోండి.\n\n  - <b>Indented</b>";
    const outcome = await saveAgentPromptAction(agentId, `${text}\n`, "Old");
    expect(outcome).toEqual({ problems: 0, prompt: text });
    expect(await draftSpec(scope, agentId)).toEqual({
      ...spec(),
      prompt: text,
    });

    const [entry] = await withOrg(scope.organizationId, (tx) =>
      tx
        .select()
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.targetId, agentId),
            eq(auditLogs.action, "agent.prompt_changed"),
          ),
        ),
    );
    expect(entry?.actorId).toBe(scope.userId);
  });

  test("the prompt and the rules don't overwrite each other, in either order", async () => {
    const { scope, agentId } = await withPrompt();
    await Promise.all([
      saveRules(agentId, ["Speak slowly."]),
      saveAgentPromptAction(agentId, "New", "Old"),
    ]);
    await saveRulesAction(
      agentId,
      ["Speak slowly.", "Be kind."],
      ["Speak slowly."],
    );
    await saveAgentPromptAction(agentId, "Newer", "New");
    expect(await draftSpec(scope, agentId)).toMatchObject({
      prompt: "Newer",
      guardrails: ["Speak slowly.", "Be kind."],
    });
  });

  test("a prompt saved somewhere else since is kept and returned, and the same save again is fine", async () => {
    const { scope, agentId } = await withPrompt();
    await saveAgentPromptAction(agentId, "Theirs", "Old");
    expect(await saveAgentPromptAction(agentId, "Mine", "Old")).toEqual({
      error: "Not saved: the prompt was changed somewhere else.",
      newer: "Theirs",
    });
    expect((await draftSpec(scope, agentId)).prompt).toBe("Theirs");
    expect(
      (await saveAgentPromptAction(agentId, "Theirs", "Old")).error,
    ).toBeUndefined();
    // Once the owner has seen it, theirs can be replaced.
    expect(
      (await saveAgentPromptAction(agentId, "Mine", "Theirs")).prompt,
    ).toBe("Mine");
  });

  test("an approved version stays as it was; the prompt goes into a new draft", async () => {
    const { scope, agentId, versionId } = await withPrompt();
    await withOrg(scope.organizationId, (tx) =>
      tx
        .update(agentVersions)
        .set({
          state: "approved",
          specHash: "hash",
          approvedBy: scope.userId,
          approvedAt: new Date(),
        })
        .where(eq(agentVersions.id, versionId)),
    );
    await saveAgentPromptAction(agentId, "New", "Old");
    const agent = (await getAgent(scope, agentId))!;
    expect(agent.spec!.prompt).toBe("New");
    const approved = agent.versions.find((v) => v.id === versionId)!;
    expect(approved).toMatchObject({ state: "approved" });
    expect(approved.spec!.prompt).toBe("Old");
    expect(agent.versions).toHaveLength(2);
  });

  test("refuses an empty, too long or invalid prompt, and an agent without one, another's or none", async () => {
    const { scope, agentId } = await withPrompt();
    for (const [prompt, why] of [
      [" \n ", "can't be empty"],
      ["x".repeat(LONGEST_PROMPT + 1), "12,000"],
      [{ text: "x" }, ""],
      [null, ""],
    ] as const) {
      const { error } = await saveAgentPromptAction(agentId, prompt, "Old");
      expect(error).toEqual(expect.stringContaining(why));
    }
    expect((await draftSpec(scope, agentId)).prompt).toBe("Old");
    expect(
      (await saveAgentPromptAction(agentId, "x".repeat(LONGEST_PROMPT), "Old"))
        .error,
    ).toBeUndefined();

    const without = await designed();
    expect(
      (await saveAgentPromptAction(without.agentId, "Mine", undefined)).error,
    ).toBe("This agent doesn't have a prompt.");
    expect(await draftSpec(without.scope, without.agentId)).toEqual(spec());
    for (const id of [agentId, "not-an-id"])
      expect(await saveAgentPromptAction(id, "Mine", "Old")).toEqual({
        error: "This agent doesn't exist.",
      });
  });
});

describe("PromptForm", () => {
  test("the prompt is in a labelled box as text, with a polite status, and Save waits for a change", () => {
    const html = renderToStaticMarkup(
      <PromptForm agentId="agent-1" prompt={"## Role\n<b>మీరు</b>"} />,
    );
    expect(html).toMatch(/<label[^>]* for="agent-prompt">Agent prompt</);
    expect(html).toContain("## Role\n&lt;b&gt;మీరు&lt;/b&gt;</textarea>");
    expect(html).toContain('role="status"');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Save prompt/);
    expect(html).not.toContain("Restore");
  });
});

describe("RulesEditor", () => {
  test("labels each rule, offers remove and add, and a placeholder for the first rule", () => {
    const html = renderToStaticMarkup(
      <RulesEditor agentId="agent-1" rules={["Be polite.", "No prices."]} />,
    );
    expect(html).toContain('for="rule-0"');
    expect(html).toContain("Rule 2");
    expect(html).toContain('aria-label="Remove rule 2"');
    expect(html).toContain("Add rule");
    expect(html).toContain("No prices.");
    expect(html).toContain('role="status"');

    const empty = renderToStaticMarkup(
      <RulesEditor agentId="agent-1" rules={[]} />,
    );
    expect(empty).toContain("Rule 1");
    expect(empty).toContain(
      "Never promise a delivery time the order system didn&#x27;t confirm.",
    );
  });
});

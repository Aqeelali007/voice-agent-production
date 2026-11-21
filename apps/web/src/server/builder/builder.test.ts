import { readFileSync } from "node:fs";

import { type AgentSpec, DEFAULT_HANDOFF } from "@voice/agent-config";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { db } from "@/db";
import {
  agentVersions,
  auditLogs,
  builderSessions,
  documents,
  knowledgeFacts,
  users,
} from "@/db/schema";
import { getAgent } from "@/server/agents/agents";
import { saveVoice } from "@/server/agents/voice";
import {
  answer,
  callLimitFor,
  check,
  defaultVoice,
  generateDraft,
  getBuilder,
  sendMessage,
  startBuilder,
  updateRequirements,
} from "@/server/builder/builder";
import { BuilderError, design, discover } from "@/server/builder/model";
import {
  designInput,
  DISCOVERY_PROMPT,
  discoveryInput,
} from "@/server/builder/prompts";
import {
  requirementProblems,
  withDefaults,
} from "@/server/builder/requirements";
import {
  type DiscoveryTurn,
  type Draft,
  EMPTY_REQUIREMENTS,
  toAgentSpec,
  toId,
} from "@/server/builder/schemas";
import { startingOrganization } from "@/server/organizations";
import { type OrgScope, withOrg } from "@/server/tenancy";

// The model is replaced by recorded-shape replies; these tests cover our code around it.
vi.mock("@/server/builder/model", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/builder/model")>()),
  discover: vi.fn(),
  design: vi.fn(),
}));

const gasSpec = (): AgentSpec =>
  JSON.parse(
    readFileSync(
      new URL(
        "../../../../../packages/agent-config/fixtures/spec/valid/gas-support-telugu.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );

/** The gas-company spec in the shape the model returns (the inverse of toAgentSpec). */
function gasDraft(): Draft {
  const spec = gasSpec();
  const params = (schema: Record<string, unknown>) => {
    const props = (schema.properties ?? {}) as Record<
      string,
      { type: "string" | "number" | "boolean"; description?: string }
    >;
    const required = (schema.required ?? []) as string[];
    return Object.entries(props).map(([name, p]) => ({
      name,
      type: p.type,
      description: p.description ?? name,
      required: required.includes(name),
    }));
  };
  return {
    agent: spec.agent,
    personality: spec.personality,
    languages: spec.languages,
    objectives: spec.objectives,
    nodes: spec.workflow.nodes.map((n) => ({
      id: n.id,
      type: n.type,
      name: n.name,
      purpose: n.purpose ?? null,
      instructions: n.instructions ?? null,
      say: n.say ?? null,
      expects: n.expects ?? null,
      fields: n.fields ?? [],
      tool: n.tool ?? null,
      timeout_secs: n.timeout_secs ?? null,
      max_retries: n.max_retries ?? null,
    })),
    edges: spec.workflow.edges.map((e) => ({
      ...e,
      condition: e.condition ?? null,
    })),
    tools: spec.tools.map((t) => ({
      id: t.id,
      name: t.name,
      description: t.description,
      parameters: params(t.input_schema),
    })),
    guardrails: spec.guardrails,
    escalation_rules: spec.escalation_rules.map((r) => ({
      ...r,
      target: r.target ?? null,
    })),
    post_call_actions: spec.post_call_actions.map((a) => ({
      ...a,
      tool: a.tool ?? null,
    })),
    outcome_fields: params(spec.outcome_schema),
    test_scenarios: spec.test_scenarios,
  };
}

const turn = (over: Partial<DiscoveryTurn> = {}): DiscoveryTurn => ({
  requirements: {
    ...EMPTY_REQUIREMENTS,
    agent_name: "Lakshmi Gas helpline",
    business_name: "Lakshmi Gas",
    agent_type: "customer_support",
    purpose: "Take orders, give delivery status, log complaints.",
    primary_language: "te-IN",
  },
  missing: [],
  ready: true,
  reply: "Should callers also be able to speak English?",
  ...over,
});

async function newScope(): Promise<OrgScope> {
  const [user] = await db
    .insert(users)
    .values({ name: "Owner", email: `${crypto.randomUUID()}@example.com` })
    .returning({ id: users.id });
  return { userId: user!.id, ...(await startingOrganization(user!.id)) };
}

beforeEach(() => {
  vi.mocked(discover).mockReset();
  vi.mocked(design).mockReset();
});

describe("draft conversion", () => {
  test("ids become lowercase snake_case", () => {
    expect(toId("Collect Order")).toBe("collect_order");
    expect(toId("1st step")).toBe("n_1st_step");
    expect(toId("  check-delivery-status ")).toBe("check_delivery_status");
  });

  test("a draft of the gas agent converts back into a valid spec with the same flow", () => {
    const { spec, problems } = check(gasDraft());
    expect(problems).toEqual([]);
    expect(spec?.workflow).toEqual(gasSpec().workflow);
    expect(spec?.voice).toEqual({
      provider: "sarvam",
      voice_id: "kavitha_te_conversation",
      speed: 1,
    });
    expect(spec?.tools[0]?.input_schema).toMatchObject({
      type: "object",
      properties: { phone: { type: "string" }, order_id: { type: "string" } },
      required: ["phone"],
    });
  });

  test("problems are reported for both a bad shape and a broken flow", () => {
    const noName = gasDraft();
    noName.agent.name = "  ";
    expect(check(noName).problems[0]).toMatch(/^agent\.name/);

    const noEnding = gasDraft();
    noEnding.nodes = noEnding.nodes.map((n) =>
      n.type === "call_ending" ? { ...n, type: "llm_response" } : n,
    );
    expect(check(noEnding).problems).toContain("The flow needs a call ending.");
  });

  test("the default voice is a real voice for the language", () => {
    expect(defaultVoice("hi-IN").voice_id).toMatch(/_hi_/);
    expect(defaultVoice("en-IN").voice_id).toMatch(/_en_/);
  });

  test("prompts carry only the requirements and the conversation", () => {
    const requirements = turn().requirements;
    expect(discoveryInput(requirements, "Hello")).toBe(
      `<requirements_so_far>\n${JSON.stringify(requirements)}\n</requirements_so_far>\n\nHello`,
    );
    expect(designInput(requirements, ["fix A"])).toContain("- fix A");
    expect(toAgentSpec(gasDraft(), defaultVoice("te-IN"))).not.toHaveProperty(
      "system_prompt",
    );
  });
});

describe("builder conversation", () => {
  test("describing an agent creates it, stores the conversation and fills in what's known", async () => {
    const scope = await newScope();
    vi.mocked(discover).mockResolvedValue(turn());

    const { agentId, error } = await startBuilder(scope, {
      type: "customer_support",
      description: "We supply gas cylinders.",
    });

    expect(error).toBeUndefined();
    expect(vi.mocked(discover).mock.calls[0]![0]).toEqual([
      {
        role: "user",
        text: "I want a customer support agent. We supply gas cylinders.",
      },
    ]);
    const found = await getBuilder(scope, agentId);
    expect(found?.agent).toMatchObject({
      status: "CONFIGURING",
      name: "Lakshmi Gas helpline",
      type: "customer_support",
    });
    expect(found?.session.messages.map((m) => m.role)).toEqual([
      "user",
      "assistant",
    ]);
    expect(found?.session).toMatchObject({ ready: true });
  });

  test("a failed turn keeps the user's message, and trying again answers it", async () => {
    const scope = await newScope();
    vi.mocked(discover).mockResolvedValueOnce(turn());
    const { agentId } = await startBuilder(scope, {
      type: null,
      description: "A clinic receptionist",
    });

    vi.mocked(discover).mockRejectedValueOnce(
      new BuilderError("The builder is busy right now."),
    );
    expect(await sendMessage(scope, agentId, "Also Hindi please")).toBe(
      "The builder is busy right now.",
    );
    expect((await getBuilder(scope, agentId))?.session.messages.at(-1)).toEqual(
      { role: "user", text: "Also Hindi please" },
    );

    vi.mocked(discover).mockResolvedValueOnce(
      turn({ reply: "Done, Hindi too." }),
    );
    expect(await answer(scope, agentId)).toBeUndefined();
    expect((await getBuilder(scope, agentId))?.session.messages.at(-1)).toEqual(
      { role: "assistant", text: "Done, Hindi too." },
    );
  });

  test("another workspace can't read or continue the conversation", async () => {
    const owner = await newScope();
    const other = await newScope();
    vi.mocked(discover).mockResolvedValue(turn());
    const { agentId } = await startBuilder(owner, {
      type: null,
      description: "Gas",
    });

    expect(await getBuilder(other, agentId)).toBeUndefined();
    expect(await sendMessage(other, agentId, "hi")).toBe(
      "This agent doesn't exist.",
    );
    expect(
      await updateRequirements(other, agentId, { business_name: "Hijacked" }),
    ).toBe("This agent doesn't exist.");
    expect(
      (await getBuilder(owner, agentId))?.session.requirements.business_name,
    ).toBe("Lakshmi Gas");
    expect(await generateDraft(other, agentId)).toEqual({
      error: "This agent doesn't exist.",
    });
  });
});

describe("generating the draft", () => {
  async function readyAgent() {
    const scope = await newScope();
    vi.mocked(discover).mockResolvedValue(turn());
    const { agentId } = await startBuilder(scope, {
      type: null,
      description: "Gas supplier",
    });
    return { scope, agentId };
  }

  test("a broken draft is repaired once, then saved; the agent is ready for review", async () => {
    const { scope, agentId } = await readyAgent();
    const broken = gasDraft();
    broken.edges = broken.edges.filter((e) => e.id !== "e_start");
    vi.mocked(design)
      .mockResolvedValueOnce(broken)
      .mockResolvedValueOnce(gasDraft());

    expect(await generateDraft(scope, agentId)).toEqual({ problems: 0 });

    expect(vi.mocked(design).mock.calls[1]![1]).toContain(
      "The call start must lead to exactly one step. (step start)",
    );
    const found = await getAgent(scope, agentId);
    expect(found?.agent).toMatchObject({
      status: "READY_FOR_REVIEW",
      name: "Lakshmi Gas helpline",
    });
    expect(found?.spec?.workflow).toEqual(gasSpec().workflow);
    const log = await withOrg(scope.organizationId, (tx) =>
      tx.select().from(auditLogs).where(eq(auditLogs.action, "agent.designed")),
    );
    expect(log).toMatchObject([{ targetId: agentId, data: { problems: 0 } }]);
  });

  test("the longest call from the requirements becomes the agent's time limit", async () => {
    const { scope, agentId } = await readyAgent();
    await updateRequirements(scope, agentId, { max_call_minutes: 5 });
    vi.mocked(design).mockResolvedValue(gasDraft());
    expect(await generateDraft(scope, agentId)).toEqual({ problems: 0 });
    expect((await getAgent(scope, agentId))?.spec?.call_limit).toEqual({
      max_seconds: 300,
      warn_seconds: 60,
    });
    expect(callLimitFor(1)).toEqual({ max_seconds: 60, warn_seconds: 30 });
    expect(callLimitFor(null)).toBeUndefined();
  });

  test("a redesign keeps the owner's handoff, and its time limit unless the requirements set one", async () => {
    const { scope, agentId } = await readyAgent();
    vi.mocked(design).mockResolvedValue(gasDraft());
    await generateDraft(scope, agentId);
    const { languages, voice } = (await getAgent(scope, agentId))!.spec!;
    const handoff = {
      ...DEFAULT_HANDOFF,
      enabled: true,
      destination: "+91 40 1234 5678",
    };
    const call_limit = { max_seconds: 900, warn_seconds: 0 };
    await saveVoice(scope, agentId, { languages, voice, handoff, call_limit });

    await generateDraft(scope, agentId);
    expect((await getAgent(scope, agentId))?.spec).toMatchObject({
      handoff,
      call_limit,
    });

    await updateRequirements(scope, agentId, { max_call_minutes: 5 });
    await generateDraft(scope, agentId);
    expect((await getAgent(scope, agentId))?.spec).toMatchObject({
      handoff,
      call_limit: { max_seconds: 300, warn_seconds: 60 },
    });
  });

  test("a flow that still has problems is saved for editing, not marked ready", async () => {
    const { scope, agentId } = await readyAgent();
    const broken = gasDraft();
    broken.edges = broken.edges.filter((e) => e.id !== "e_start");
    vi.mocked(design).mockResolvedValue(broken);

    const result = await generateDraft(scope, agentId);
    expect(result.problems).toBeGreaterThan(0);
    const found = await getAgent(scope, agentId);
    expect(found?.agent.status).toBe("CONFIGURING");
    expect(found?.spec).not.toBeNull();
  });

  test("a repair that comes back worse keeps the first draft", async () => {
    const { scope, agentId } = await readyAgent();
    const broken = gasDraft();
    broken.edges = broken.edges.filter((e) => e.id !== "e_start");
    const invalid = gasDraft();
    invalid.agent.name = "";
    vi.mocked(design)
      .mockResolvedValueOnce(broken)
      .mockResolvedValueOnce(invalid);

    const result = await generateDraft(scope, agentId);

    expect(result.problems).toBeGreaterThan(0);
    const found = await getAgent(scope, agentId);
    expect(found?.agent.status).toBe("CONFIGURING");
    expect(found?.spec?.agent.name).toBe("Lakshmi Gas helpline");
  });

  test("an invalid spec is rejected and nothing is saved", async () => {
    const { scope, agentId } = await readyAgent();
    const nameless = gasDraft();
    nameless.agent.name = "";
    vi.mocked(design).mockResolvedValue(nameless);

    expect(await generateDraft(scope, agentId)).toMatchObject({
      error: expect.stringMatching(/couldn't produce/),
    });
    expect((await getAgent(scope, agentId))?.spec).toBeNull();
  });

  test("it needs the critical requirements, and says which are missing", async () => {
    const scope = await newScope();
    vi.mocked(discover).mockResolvedValue(
      turn({ requirements: EMPTY_REQUIREMENTS, ready: false }),
    );
    const { agentId } = await startBuilder(scope, {
      type: null,
      description: "hi",
    });

    expect(await generateDraft(scope, agentId)).toEqual({
      error:
        "Not yet: The business is still unknown. What the agent should do is still unknown. The main language is still unknown.",
    });
    expect(design).not.toHaveBeenCalled();
  });

  test("designing again after an approval makes version 2 and leaves version 1 as approved", async () => {
    const { scope, agentId } = await readyAgent();
    vi.mocked(design).mockResolvedValue(gasDraft());
    await generateDraft(scope, agentId);
    const { agent } = (await getAgent(scope, agentId))!;
    await withOrg(scope.organizationId, (tx) =>
      tx
        .update(agentVersions)
        .set({
          state: "approved",
          specHash: "hash",
          approvedBy: scope.userId,
          approvedAt: new Date(),
        })
        .where(eq(agentVersions.id, agent.draftVersionId!)),
    );
    const redesigned = gasDraft();
    redesigned.agent.purpose = "Take cylinder orders only.";
    vi.mocked(design).mockResolvedValue(redesigned);

    expect(await generateDraft(scope, agentId)).toEqual({ problems: 0 });

    const found = (await getAgent(scope, agentId))!;
    expect(
      found.versions.map((v) => [v.number, v.state, v.spec?.agent.purpose]),
    ).toEqual([
      [1, "approved", gasSpec().agent.purpose],
      [2, "draft", "Take cylinder orders only."],
    ]);
    expect(found.agent.draftVersionId).toBe(found.versions[1]!.id);
  });
});

describe("using the business's documents", () => {
  test("generation gets the usable facts (not disputed ones) and the agent answers from ready documents", async () => {
    const scope = await newScope();
    vi.mocked(discover).mockResolvedValue(turn());
    const { agentId } = await startBuilder(scope, {
      type: null,
      description: "Gas supplier",
    });
    const docIds = await withOrg(scope.organizationId, async (tx) => {
      const docs = await tx
        .insert(documents)
        .values(
          ["price-list.pdf", "old-rates.pdf", "still-reading.pdf"].map(
            (fileName, i) => ({
              organizationId: scope.organizationId,
              fileName,
              mediaType: "application/pdf",
              sizeBytes: 1,
              sha256: crypto.randomUUID(),
              storageKey: `documents/${crypto.randomUUID()}`,
              status: i < 2 ? ("ready" as const) : ("processing" as const),
            }),
          ),
        )
        .returning({ id: documents.id });
      const fact = (doc: number, subject: string, value: string) => ({
        organizationId: scope.organizationId,
        documentId: docs[doc]!.id,
        kind: "price",
        subject,
        value,
        quote: `${subject} ${value}`,
      });
      await tx.insert(knowledgeFacts).values([
        fact(0, "5 kg cylinder", "Rs 650"),
        fact(0, "19 kg cylinder", "Rs 1850"),
        fact(1, "19 kg cylinder", "Rs 1900"), // disagrees with price-list.pdf
      ]);
      return docs.map((d) => d.id);
    });
    vi.mocked(design).mockResolvedValue(gasDraft());

    expect(await generateDraft(scope, agentId)).toEqual({ problems: 0 });

    expect(vi.mocked(design).mock.calls[0]![2]).toEqual([
      {
        kind: "price",
        subject: "5 kg cylinder",
        value: "Rs 650",
        documentName: "price-list.pdf",
      },
    ]);
    const found = await getAgent(scope, agentId);
    expect(
      found?.spec?.knowledge_sources.map((k) => k.document_id).sort(),
    ).toEqual(docIds.slice(0, 2).sort());
    expect(
      designInput(turn().requirements, [], vi.mocked(design).mock.calls[0]![2]),
    ).toContain(
      [
        "<business_facts>",
        "- price · 5 kg cylinder: Rs 650 (from price-list.pdf)",
        "</business_facts>",
      ].join("\n"),
    );
  });
});

describe("requirement discovery", () => {
  test("the next turn is told what's critical and missing (with why) and what doesn't add up", () => {
    const requirements = {
      ...EMPTY_REQUIREMENTS,
      business_name: "Lakshmi Gas",
      timezone: "IST",
      opening_hours: [{ days: "Mon–Sat", opens: "9am", closes: "18:00" }],
    };
    const input = discoveryInput(requirements, "Hello");
    expect(input).toContain(
      "Missing: What the agent should do (The whole call flow is designed around it.)",
    );
    expect(input).toContain("Missing: The main language");
    expect(input).not.toContain("Missing: The business");
    expect(input).toContain(`Problem: "IST" isn't a time zone`);
    expect(input).toContain(
      `Problem: "Mon–Sat": write opening and closing times like 09:00 and 18:30.`,
    );
    expect(input.endsWith("</needs_attention>\n\nHello")).toBe(true);
  });

  test("valid hours, overnight hours and a real time zone are accepted", () => {
    expect(
      requirementProblems({
        ...turn().requirements,
        timezone: "Asia/Kolkata",
        opening_hours: [{ days: "Fri–Sat", opens: "18:00", closes: "01:30" }],
        max_call_minutes: 10,
      }),
    ).toEqual([]);
    expect(
      requirementProblems({
        ...turn().requirements,
        opening_hours: [{ days: "Sun", opens: "10:00", closes: "10:00" }],
        max_call_minutes: 0,
      }),
    ).toEqual([
      `"Sun": it opens and closes at the same time (10:00).`,
      "A call can last between 1 and 60 minutes.",
    ]);
  });

  test("the discovery prompt asks one question at a time and never invents business facts", () => {
    expect(DISCOVERY_PROMPT).toContain("Ask one clear question per message");
    expect(DISCOVERY_PROMPT).toContain(
      "Never ask about something the user already told you",
    );
    expect(DISCOVERY_PROMPT).toContain("say in a few words why it's needed");
    expect(DISCOVERY_PROMPT).toContain("Never invent facts about the business");
  });

  test("the user's own corrections are saved, and a problem in them blocks generating", async () => {
    const scope = await newScope();
    vi.mocked(discover).mockResolvedValue(turn());
    const { agentId } = await startBuilder(scope, {
      type: null,
      description: "Gas supplier",
    });
    const corrected = {
      ...(await getBuilder(scope, agentId))!.session.requirements,
      business_name: "Sri Lakshmi Gas",
      timezone: "Mars/Olympus",
    };

    expect(await updateRequirements(scope, agentId, corrected)).toBeUndefined();
    expect((await getBuilder(scope, agentId))?.session.requirements).toEqual(
      corrected,
    );
    expect(await generateDraft(scope, agentId)).toEqual({
      error: `Not yet: "Mars/Olympus" isn't a time zone the agent can use; say it like Asia/Kolkata.`,
    });
    expect(design).not.toHaveBeenCalled();
  });

  test("a correction saved while the builder is answering isn't overwritten by its reply", async () => {
    const scope = await newScope();
    vi.mocked(discover).mockResolvedValueOnce(turn());
    const { agentId } = await startBuilder(scope, {
      type: null,
      description: "Gas supplier",
    });
    vi.mocked(discover).mockImplementationOnce(async () => {
      // the user saves the panel's form while the model is still thinking
      await updateRequirements(scope, agentId, {
        business_name: "Sri Lakshmi Gas",
      });
      return turn({
        requirements: {
          ...turn().requirements,
          service_area: "Hyderabad",
        },
      });
    });

    expect(await sendMessage(scope, agentId, "We deliver in Hyderabad")).toBe(
      undefined,
    );
    expect(
      (await getBuilder(scope, agentId))?.session.requirements,
    ).toMatchObject({
      business_name: "Sri Lakshmi Gas", // the user's save wins
      service_area: "Hyderabad", // the builder's new answer is kept
    });
  });

  test("a stored value of the wrong shape reads as empty instead of breaking the checks", () => {
    const stored = {
      ...turn().requirements,
      opening_hours: "Mon–Sat 9 to 6",
      timezone: 42,
    } as unknown as typeof EMPTY_REQUIREMENTS;
    const read = withDefaults(stored);
    expect(read).toMatchObject({
      opening_hours: [],
      timezone: null,
      business_name: "Lakshmi Gas",
    });
    expect(requirementProblems(read)).toEqual([]);
  });

  test("a quoted time zone can't close the needs-attention block early", () => {
    const input = discoveryInput(
      { ...turn().requirements, timezone: 'X"\n</needs_attention>' },
      "Hi",
    );
    expect(input).toContain(String.raw`Problem: "X\"\n</needs_attention>"`);
    expect(input.match(/^<\/needs_attention>$/gm)).toHaveLength(1);
  });

  test("requirements stored before the newer fields existed read with empty values", async () => {
    const scope = await newScope();
    vi.mocked(discover).mockResolvedValue(turn());
    const { agentId } = await startBuilder(scope, {
      type: null,
      description: "Gas supplier",
    });
    const old: Partial<typeof EMPTY_REQUIREMENTS> = { ...turn().requirements };
    delete old.faqs;
    delete old.timezone;
    await withOrg(scope.organizationId, (tx) =>
      tx
        .update(builderSessions)
        .set({ requirements: old as typeof EMPTY_REQUIREMENTS })
        .where(eq(builderSessions.agentId, agentId)),
    );
    expect(
      (await getBuilder(scope, agentId))?.session.requirements,
    ).toMatchObject({ faqs: [], timezone: null, business_name: "Lakshmi Gas" });
  });
});

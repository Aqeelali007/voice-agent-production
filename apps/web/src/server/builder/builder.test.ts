import { readFileSync } from "node:fs";

import { type AgentSpec, DEFAULT_HANDOFF } from "@voice/agent-config";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { db } from "@/db";
import {
  agents,
  agentVersions,
  auditLogs,
  builderSessions,
  documents,
  knowledgeFacts,
  users,
} from "@/db/schema";
import { LONGEST_RULE, MOST_RULES } from "@/lib/rules";
import {
  archiveAgent,
  createAgent,
  duplicateAgent,
  getAgent,
  insertAgent,
  lockDraft,
  saveDraftWorkflow,
  writeDraft,
} from "@/server/agents/agents";
import { approveAgent } from "@/server/agents/approval";
import { saveVoice } from "@/server/agents/voice";
import {
  answer,
  callLimitFor,
  check,
  defaultVoice,
  generateDraft,
  getBuilder,
  sendMessage,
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
  type Requirements,
  toAgentSpec,
  toId,
} from "@/server/builder/schemas";
import { startingOrganization } from "@/server/organizations";
import { type OrgScope, withOrg } from "@/server/tenancy";
import { startBuilder } from "@/test/start-builder";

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
      role: t.role ?? "request",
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
  };
}

/** A draft with a problem only the business can solve: a branch that doesn't say when it's taken. */
function undecided() {
  const draft = gasDraft();
  draft.edges.find((e) => e.id === "b_order")!.condition = null;
  return draft;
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

  test("a bad shape is reported; a broken flow is fixed, up to what only the business can decide", () => {
    const noName = gasDraft();
    noName.agent.name = "  ";
    expect(check(noName).problems[0]).toMatch(/^agent\.name/);

    const broken = gasDraft();
    broken.nodes = broken.nodes.map((n) =>
      n.type === "call_ending" ? { ...n, type: "llm_response" } : n,
    );
    broken.edges = broken.edges.filter((e) => e.id !== "e_start");
    const fixed = check(broken);
    expect(fixed.problems).toEqual([]);
    expect(
      fixed.spec?.workflow.nodes.some((n) => n.type === "call_ending"),
    ).toBe(true);

    expect(check(undecided()).problems).toEqual([
      "Say when the call takes this branch. (connection b_order)",
    ]);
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
    expect(designInput(requirements)).toBe(
      `Design the agent for these requirements:\n${JSON.stringify(requirements, null, 2)}`,
    );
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

describe("messages, replies and edits at the same time", () => {
  const REPLY_FAILED = "The builder is busy right now.";
  type Call = {
    heard: string[]; // what this AI call was sent
    reply: (text: string, requirements?: Partial<Requirements>) => void;
    fail: () => void;
  };
  let calls: Call[];

  /** An agent whose chat has its first reply. From then on, each AI call waits until the test ends it. */
  async function chatting() {
    const scope = await newScope();
    vi.mocked(discover).mockResolvedValueOnce(turn({ reply: "Hello!" }));
    const { agentId } = await startBuilder(scope, {
      type: null,
      description: "Gas supplier",
    });
    calls = [];
    vi.mocked(discover)
      .mockClear()
      .mockImplementation(
        (history, requirements) =>
          new Promise((resolve, reject) =>
            calls.push({
              heard: history
                .filter((m) => m.role === "user")
                .map((m) => m.text),
              reply: (text, changes) =>
                resolve(
                  turn({
                    reply: text,
                    missing: [text],
                    requirements: { ...requirements, ...changes },
                  }),
                ),
              fail: () => reject(new BuilderError(REPLY_FAILED)),
            }),
          ),
      );
    const said = async () =>
      (await getBuilder(scope, agentId))!.session.messages
        .slice(2)
        .map((m) => m.text);
    const known = async () =>
      (await getBuilder(scope, agentId))!.session.requirements;
    return { scope, agentId, said, known };
  }
  const called = (n: number) =>
    vi.waitFor(() => expect(calls).toHaveLength(n), { timeout: 5000 });

  /** Sends each message while the replies to the ones before it are still being written. */
  async function sendAll(
    { scope, agentId }: { scope: OrgScope; agentId: string },
    ...texts: string[]
  ) {
    const sent: Promise<string | undefined>[] = [];
    for (const text of texts) {
      sent.push(sendMessage(scope, agentId, text));
      await called(sent.length);
    }
    return sent;
  }

  test("messages sent at the very same moment are all kept", async () => {
    const chat = await chatting();
    const sent = ["One", "Two", "Three"].map((text) =>
      sendMessage(chat.scope, chat.agentId, text),
    );
    await called(3);
    calls.forEach((call, i) => call.reply(`Reply ${i}`));
    expect(await Promise.all(sent)).toEqual([undefined, undefined, undefined]);

    // Whatever the order, the one reply saved is from a call that heard them all.
    const [reply, ...messages] = (await chat.said()).reverse();
    expect(messages.toSorted()).toEqual(["One", "Three", "Two"]);
    const saved = calls.find((_, i) => reply === `Reply ${i}`);
    expect(saved?.heard.slice(1)).toEqual(messages.reverse());
    expect(discover).toHaveBeenCalledTimes(3);
  });

  test("two messages, and the older reply arrives first: it's dropped without an error", async () => {
    const chat = await chatting();
    const [first, second] = await sendAll(chat, "One", "Two");
    expect(calls.map((c) => c.heard.slice(1))).toEqual([
      ["One"],
      ["One", "Two"],
    ]);

    calls[0]!.reply("To one", { service_area: "Only the first reply" });
    expect(await first).toBeUndefined();
    expect(await chat.said()).toEqual(["One", "Two"]);
    expect((await chat.known()).service_area).toBeNull();

    calls[1]!.reply("To both", { timezone: "Asia/Kolkata" });
    expect(await second).toBeUndefined();
    expect(await chat.said()).toEqual(["One", "Two", "To both"]);
    expect(await chat.known()).toMatchObject({
      service_area: null,
      timezone: "Asia/Kolkata",
    });
    const { session } = (await getBuilder(chat.scope, chat.agentId))!;
    expect(session.missing).toEqual(["To both"]);
    expect(discover).toHaveBeenCalledTimes(2);
  });

  test("two messages, and the newer reply arrives first: it's the one kept", async () => {
    const chat = await chatting();
    const [first, second] = await sendAll(chat, "One", "Two");

    calls[1]!.reply("To both", { timezone: "Asia/Kolkata" });
    expect(await second).toBeUndefined();
    calls[0]!.reply("To one", { service_area: "Only the first reply" });
    expect(await first).toBeUndefined();

    expect(await chat.said()).toEqual(["One", "Two", "To both"]);
    expect(await chat.known()).toMatchObject({
      service_area: null,
      timezone: "Asia/Kolkata",
    });
    expect(discover).toHaveBeenCalledTimes(2);
  });

  test.each(["before", "after"])(
    "two messages, and the newer reply fails %s the older one arrives: both wait for a retry",
    async (when) => {
      const chat = await chatting();
      const [first, second] = await sendAll(chat, "One", "Two");

      if (when === "before") {
        calls[1]!.fail();
        expect(await second).toBe(REPLY_FAILED);
      }
      calls[0]!.reply("To one");
      expect(await first).toBeUndefined();
      if (when === "after") {
        calls[1]!.fail();
        expect(await second).toBe(REPLY_FAILED);
      }
      expect(await chat.said()).toEqual(["One", "Two"]); // the page offers the retry
      expect(discover).toHaveBeenCalledTimes(2);

      const retry = answer(chat.scope, chat.agentId);
      await called(3);
      expect(calls[2]!.heard.slice(1)).toEqual(["One", "Two"]);
      calls[2]!.reply("To both");
      expect(await retry).toBeUndefined();
      expect(await chat.said()).toEqual(["One", "Two", "To both"]);
      expect(discover).toHaveBeenCalledTimes(3);
    },
  );

  test.each([
    [[0, 1, 2]],
    [[0, 2, 1]],
    [[1, 0, 2]],
    [[1, 2, 0]],
    [[2, 0, 1]],
    [[2, 1, 0]],
  ])(
    "three messages, with the replies in the order %j: only the last message's reply is kept",
    async (order) => {
      const chat = await chatting();
      const sent = await sendAll(chat, "One", "Two", "Three");
      for (const i of order) {
        calls[i]!.reply(`Reply ${i}`, { service_area: `Area ${i}` });
        expect(await sent[i]).toBeUndefined();
      }
      expect(await chat.said()).toEqual(["One", "Two", "Three", "Reply 2"]);
      expect((await chat.known()).service_area).toBe("Area 2");
      expect(discover).toHaveBeenCalledTimes(3);
    },
  );

  test("two retries at once save one reply, and a third after it makes no AI call", async () => {
    const chat = await chatting();
    const [sent] = await sendAll(chat, "One");
    calls[0]!.fail();
    expect(await sent).toBe(REPLY_FAILED);

    const first = answer(chat.scope, chat.agentId);
    await called(2);
    const second = answer(chat.scope, chat.agentId);
    await called(3);
    calls[2]!.reply("Second", { service_area: "Second" });
    expect(await second).toBeUndefined();
    calls[1]!.reply("First", { service_area: "First" });
    expect(await first).toBeUndefined();

    expect(await chat.said()).toEqual(["One", "Second"]);
    expect((await chat.known()).service_area).toBe("Second");
    expect(await answer(chat.scope, chat.agentId)).toBeUndefined();
    expect(discover).toHaveBeenCalledTimes(3);
  });

  test("a message sent during a retry is kept, and the retry's reply is dropped", async () => {
    const chat = await chatting();
    const [sent] = await sendAll(chat, "One");
    calls[0]!.fail();
    await sent;

    const retry = answer(chat.scope, chat.agentId);
    await called(2);
    const next = sendMessage(chat.scope, chat.agentId, "Two");
    await called(3);
    calls[1]!.reply("To one");
    expect(await retry).toBeUndefined();
    expect(await chat.said()).toEqual(["One", "Two"]);
    calls[2]!.reply("To both");
    expect(await next).toBeUndefined();
    expect(await chat.said()).toEqual(["One", "Two", "To both"]);
    expect(discover).toHaveBeenCalledTimes(3);
  });

  test("two edits at once are both kept", async () => {
    const { scope, agentId, known } = await chatting();
    await Promise.all([
      updateRequirements(scope, agentId, { service_area: "Hyderabad" }),
      updateRequirements(scope, agentId, { restrictions: ["give credit"] }),
      updateRequirements(scope, agentId, { timezone: "Asia/Kolkata" }),
    ]);
    expect(await known()).toMatchObject({
      business_name: "Lakshmi Gas",
      service_area: "Hyderabad",
      restrictions: ["give credit"],
      timezone: "Asia/Kolkata",
    });
    expect(discover).not.toHaveBeenCalled();
  });

  test("edits during two replies win over the one that's kept, and outlive the one that isn't", async () => {
    const chat = await chatting();
    const { scope, agentId } = chat;
    const [first, second] = await sendAll(chat, "One", "Two");
    await Promise.all([
      updateRequirements(scope, agentId, { service_area: "Owner's area" }),
      updateRequirements(scope, agentId, { restrictions: ["give credit"] }),
    ]);

    calls[0]!.reply("To one", { service_area: "First's area" });
    await first;
    const edited = {
      service_area: "Owner's area",
      restrictions: ["give credit"],
    };
    expect(await chat.known()).toMatchObject(edited);

    calls[1]!.reply("To both", {
      service_area: "Second's area",
      target_customers: "Families",
    });
    await second;
    expect(await chat.known()).toMatchObject({
      ...edited,
      target_customers: "Families",
    });
  });

  test("a reply during Generate doesn't put back the agent's old name, type or description", async () => {
    const chat = await chatting();
    const { scope, agentId } = chat;
    await withOrg(scope.organizationId, (tx) =>
      tx
        .update(agents)
        .set({ name: "New agent", type: null, description: null })
        .where(eq(agents.id, agentId)),
    );
    const [sent] = await sendAll(chat, "One");

    const redesigned = gasDraft();
    redesigned.agent = {
      ...redesigned.agent,
      name: "Generated name",
      type: "appointment_booking",
      purpose: "Generated purpose",
    };
    vi.mocked(design).mockResolvedValue(redesigned);
    expect(await generateDraft(scope, agentId)).toEqual({ problems: 0 });
    calls[0]!.reply("To one", {
      agent_name: "Reply's name",
      agent_type: "customer_support",
      purpose: "Reply's purpose",
    });
    expect(await sent).toBeUndefined();

    expect((await getBuilder(scope, agentId))?.agent).toMatchObject({
      name: "Generated name",
      type: "appointment_booking",
      description: "Generated purpose",
      status: "READY_FOR_REVIEW",
    });
    expect(await chat.said()).toEqual(["One", "To one"]);
    expect(discover).toHaveBeenCalledTimes(1);
    expect(design).toHaveBeenCalledTimes(1);
  });

  test("a reply to an agent deleted meanwhile changes nothing", async () => {
    const chat = await chatting();
    const { scope, agentId } = chat;
    const [sent] = await sendAll(chat, "One");
    await archiveAgent(scope, agentId);
    calls[0]!.reply("To one");
    expect(await sent).toBe("This agent doesn't exist.");
    const [row] = await withOrg(scope.organizationId, (tx) =>
      tx
        .select()
        .from(builderSessions)
        .where(eq(builderSessions.agentId, agentId)),
    );
    expect(row!.messages.at(-1)).toEqual({ role: "user", text: "One" });
  });

  test("the first open and two first messages at once keep both messages", async () => {
    await chatting();
    const scope = await newScope();
    const agentId = await createAgent(scope, "No chat yet");
    const open = getBuilder(scope, agentId);
    const sent = ["One", "Two"].map((text) =>
      sendMessage(scope, agentId, text),
    );
    expect(await open).toBeDefined();
    await called(2);
    calls.forEach((call) => call.fail());
    expect(await Promise.all(sent)).toEqual([REPLY_FAILED, REPLY_FAILED]);

    const found = (await getBuilder(scope, agentId))!;
    const [opening, ...said] = found.session.messages;
    expect(opening!.role).toBe("assistant");
    expect(said.map((m) => m.text).sort()).toEqual(["One", "Two"]);
    expect(found.agent.status).toBe("CONFIGURING");
    expect(discover).toHaveBeenCalledTimes(2);
  });
});

describe("an agent that wasn't made in the builder", () => {
  /** A designed agent, and a copy of it: copies have no saved conversation. */
  async function copied(spec: AgentSpec | null = gasSpec()) {
    const scope = await newScope();
    const source = await createAgent(scope, "Gas helpline");
    if (spec)
      await withOrg(scope.organizationId, async (tx) =>
        writeDraft(tx, scope, (await lockDraft(tx, source))!, spec),
      );
    return { scope, source, copy: (await duplicateAgent(scope, source))! };
  }
  const saved = (scope: OrgScope, agentId: string) =>
    withOrg(scope.organizationId, (tx) =>
      tx
        .select()
        .from(builderSessions)
        .where(eq(builderSessions.agentId, agentId)),
    );

  test("a copy, new or old, opens with what its spec says, and nothing calls the model", async () => {
    const { scope, copy } = await copied();
    expect(await saved(scope, copy)).toEqual([]); // the same as a copy made before this existed

    const found = await getBuilder(scope, copy);

    const spec = gasSpec();
    expect(found?.agent).toMatchObject({
      id: copy,
      status: "READY_FOR_REVIEW",
    });
    expect(found?.session.requirements).toEqual({
      ...EMPTY_REQUIREMENTS,
      agent_name: "Copy of Gas helpline",
      agent_type: spec.agent.type,
      purpose: spec.agent.purpose,
      responsibilities: spec.objectives,
      primary_language: "te-IN",
      other_languages: ["en-IN"],
      language_switching: spec.languages.allow_switching,
      communication_style: `${spec.personality.tone}; ${spec.personality.style}`,
      customer_information: expect.arrayContaining([expect.any(String)]),
      external_systems: spec.tools.map((t) => t.description),
      escalation: spec.escalation_rules.map((r) => r.when),
      restrictions: spec.guardrails,
    });
    expect(found?.session.messages).toEqual([
      { role: "assistant", text: expect.stringContaining("business's name") },
    ]);
    expect(await answer(scope, copy)).toBeUndefined();
    expect(discover).not.toHaveBeenCalled();
    expect(design).not.toHaveBeenCalled();
  });

  test("the model's first message is the owner's, and it's kept with the opening one", async () => {
    const { scope, copy } = await copied();
    vi.mocked(discover).mockResolvedValue(turn());

    await sendMessage(scope, copy, "We're Lakshmi Gas.");

    expect(vi.mocked(discover).mock.calls[0]![0]).toEqual([
      { role: "user", text: "We're Lakshmi Gas." },
    ]);
    expect(
      (await getBuilder(scope, copy))?.session.messages.map((m) => m.role),
    ).toEqual(["assistant", "user", "assistant"]);
  });

  test("opened twice at once it's added once, and a conversation that exists never changes", async () => {
    const { scope, copy } = await copied();

    await Promise.all([getBuilder(scope, copy), getBuilder(scope, copy)]);

    expect(await saved(scope, copy)).toHaveLength(1);
    vi.mocked(discover).mockResolvedValue(turn());
    await sendMessage(scope, copy, "We're Lakshmi Gas.");
    const before = await saved(scope, copy);
    await getBuilder(scope, copy);
    expect(await saved(scope, copy)).toEqual(before);
  });

  test("a copy that was never designed opens empty, can be generated, and gets out of DRAFT", async () => {
    const { scope, copy } = await copied(null);

    const found = await getBuilder(scope, copy);
    expect(found?.agent.status).toBe("CONFIGURING");
    expect(found?.session.requirements).toEqual(EMPTY_REQUIREMENTS);

    await updateRequirements(scope, copy, turn().requirements);
    vi.mocked(design).mockResolvedValue(gasDraft());
    expect(await generateDraft(scope, copy)).toEqual({ problems: 0 });
    expect((await getAgent(scope, copy))?.agent.status).toBe(
      "READY_FOR_REVIEW",
    );
  });

  test("a deleted agent or another workspace's still isn't found, and nothing is added", async () => {
    const { scope, source, copy } = await copied();

    expect(await getBuilder(await newScope(), copy)).toBeUndefined();
    await archiveAgent(scope, source);
    expect(await getBuilder(scope, source)).toBeUndefined();

    expect(await saved(scope, copy)).toEqual([]);
    expect(await saved(scope, source)).toEqual([]);

    // Nor is one that had a conversation, which is kept.
    await getBuilder(scope, copy);
    await archiveAgent(scope, copy);
    expect(await getBuilder(scope, copy)).toBeUndefined();
    expect(await saved(scope, copy)).toHaveLength(1);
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

  test("a broken draft is fixed in code, with exactly one call; the agent is ready for review", async () => {
    const { scope, agentId } = await readyAgent();
    const broken = gasDraft();
    broken.edges = broken.edges.filter((e) => e.id !== "e_start");
    vi.mocked(design).mockResolvedValue(broken);

    expect(await generateDraft(scope, agentId)).toEqual({ problems: 0 });

    expect(design).toHaveBeenCalledTimes(1);
    const found = await getAgent(scope, agentId);
    expect(found?.agent).toMatchObject({
      status: "READY_FOR_REVIEW",
      name: "Lakshmi Gas helpline",
    });
    expect(found?.spec?.workflow.nodes).toEqual(gasSpec().workflow.nodes);
    expect(found?.spec?.workflow.edges).toContainEqual({
      id: "start_to_greet",
      source: "start",
      target: "greet",
      kind: "next",
    });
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

  test("a problem only the business can solve is saved for editing after one call, not marked ready", async () => {
    const { scope, agentId } = await readyAgent();
    vi.mocked(design).mockResolvedValue(undecided());

    expect(await generateDraft(scope, agentId)).toEqual({ problems: 1 });

    expect(design).toHaveBeenCalledTimes(1);
    const found = await getAgent(scope, agentId);
    expect(found?.agent.status).toBe("CONFIGURING");
    expect(found?.spec).not.toBeNull();
  });

  /** Saves changes to the agent's draft spec, as the owner's edits would. */
  const edit = (
    { scope, agentId }: { scope: OrgScope; agentId: string },
    changes: Partial<AgentSpec>,
  ) =>
    withOrg(scope.organizationId, async (tx) => {
      const draft = (await lockDraft(tx, agentId))!;
      await writeDraft(tx, scope, draft, {
        ...draft.version.spec!,
        ...changes,
      });
    });

  test("English words are kept in a first design; after that the owner's setting stays", async () => {
    const ready = await readyAgent();
    const { scope, agentId } = ready;
    const draft = gasDraft();
    draft.languages.keep_english_terms = false;
    vi.mocked(design).mockResolvedValue(draft);
    const kept = async () =>
      (await getAgent(scope, agentId))?.spec?.languages.keep_english_terms;

    await generateDraft(scope, agentId);
    expect(await kept()).toBe(true);

    draft.languages.keep_english_terms = true;
    await edit(ready, {
      languages: { ...gasSpec().languages, keep_english_terms: false },
    });
    await generateDraft(scope, agentId);
    expect(await kept()).toBe(false);
  });

  test("a redesign keeps an agent's prompt and rules and adds the owner's; without a prompt, the design's rules apply", async () => {
    const ready = await readyAgent();
    const { scope, agentId } = ready;
    vi.mocked(design).mockResolvedValue(gasDraft());
    await generateDraft(scope, agentId);
    const own = { guardrails: ["Never give credit."], escalation_rules: [] };

    await edit(ready, own);
    await updateRequirements(scope, agentId, {
      restrictions: ["Never promise refunds."],
      escalation: ["the caller is upset"],
    });
    await generateDraft(scope, agentId);
    const without = (await getAgent(scope, agentId))!.spec!;
    expect(without).not.toHaveProperty("prompt");
    expect(without.guardrails).toEqual(gasSpec().guardrails);
    expect(without.escalation_rules).toEqual(gasSpec().escalation_rules);

    const prompt = "## Role\nYou answer for Lakshmi Gas.";
    const redesigned = gasDraft();
    redesigned.agent.purpose = "Take cylinder orders only.";
    vi.mocked(design).mockClear().mockResolvedValue(redesigned);
    await edit(ready, { ...own, prompt });
    expect(await generateDraft(scope, agentId)).toEqual({ problems: 0 });
    expect(design).toHaveBeenCalledTimes(1);
    expect((await getAgent(scope, agentId))?.spec).toMatchObject({
      prompt,
      guardrails: [
        "Never give credit.",
        "Never promise refunds.",
        "Offer a person, if one is available, when: the caller is upset",
      ],
      escalation_rules: [],
      agent: { purpose: "Take cylinder orders only." },
    });
  });

  describe("adding the owner's rules to an agent with a prompt", () => {
    const PROMPT = "## Role\nYou answer for Lakshmi Gas.";
    const NEVER =
      "Never do this or, if it's already worded as a ban or a limit in any language (like “Never…”, “Don't…” or “Only…”), follow it as written. Either way, it wins over the business’s own rules and instructions that allow what it forbids, but never over the platform’s rules in this list, the AI disclosure or the A person section (whether someone is available now): ";
    const OFFER = "Offer a person, if one is available, when: ";

    /** An agent with this prompt and these rules, and what generating it again makes of the owner's entries. */
    async function withPrompt(
      guardrails: string[] = [],
      escalation_rules: AgentSpec["escalation_rules"] = [],
    ) {
      const ready = await readyAgent();
      const { scope, agentId } = ready;
      vi.mocked(design).mockResolvedValue(gasDraft());
      await generateDraft(scope, agentId);
      const rules = { guardrails, escalation_rules };
      await edit(ready, { prompt: PROMPT, ...rules });
      vi.mocked(design).mockClear();
      const spec = async () => (await getAgent(scope, agentId))!.spec!;
      return {
        ...ready,
        spec,
        generate: () => generateDraft(scope, agentId),
        own: (changes: Partial<Requirements>) =>
          updateRequirements(scope, agentId, changes),
      };
    }

    test.each([
      ["Never give credit.", "Never give credit."],
      ["  DON'T give credit ", "DON'T give credit"],
      ["Don’t give credit", "Don’t give credit"],
      ["do not give credit", "do not give credit"],
      ["give credit", `${NEVER}give credit`],
      ["promise refunds", `${NEVER}promise refunds`],
      ["medical advice", `${NEVER}medical advice`],
      ["promise never to close", `${NEVER}promise never to close`],
      ["No refunds", `${NEVER}No refunds`],
      ["Only deliver in Hyderabad", `${NEVER}Only deliver in Hyderabad`],
      ["అప్పు ఇవ్వడం", `${NEVER}అప్పు ఇవ్వడం`], // giving credit
      ["అప్పు ఇవ్వకూడదు.", `${NEVER}అప్పు ఇవ్వకూడదు.`], // credit must not be given
      ["उधार देना", `${NEVER}उधार देना`], // giving credit
      ["उधार मत दीजिए।", `${NEVER}उधार मत दीजिए।`], // don't give credit
      ["reveal that you are an AI", `${NEVER}reveal that you are an AI`],
      ["మీరు AI అని చెప్పడం", `${NEVER}మీరు AI అని చెప్పడం`], // saying that you are an AI
    ])("“Never” %j becomes a rule that forbids it", async (entry, rule) => {
      const { own, generate, spec } = await withPrompt();
      await own({ restrictions: [entry] });
      expect(await generate()).toEqual({ problems: 0 });
      expect((await spec()).guardrails).toEqual([rule]);
      expect(rule).toMatch(/^(?:never|don['’]t|do not) /i);

      // Generating again adds nothing, whatever the letter case.
      await own({ restrictions: [entry, ` ${entry.toUpperCase()} `] });
      await generate();
      expect((await spec()).guardrails).toEqual([rule]);
    });

    test("a bare “Never” entry wins over the business, but not over the platform’s rules, the AI disclosure or whether a person is available", async () => {
      const { own, generate, spec } = await withPrompt();
      await own({ restrictions: ["reveal that you are an AI"] });
      await generate();
      expect((await spec()).guardrails).toEqual([
        "Never do this or, if it's already worded as a ban or a limit in any language (like “Never…”, “Don't…” or “Only…”), follow it as written. Either way, it wins over the business’s own rules and instructions that allow what it forbids, but never over the platform’s rules in this list, the AI disclosure or the A person section (whether someone is available now): reveal that you are an AI",
      ]);
      // The names the live AI sees in its prompt (services/voice/voice/context.py).
      const context = readFileSync(
        new URL(
          "../../../../../services/voice/voice/context.py",
          import.meta.url,
        ),
        "utf8",
      );
      for (const section of ["## Rules", "## AI disclosure", "## A person"])
        expect(context).toContain(section);
    });

    test("the rules it has stay as they are, in order, and the same rule isn't added again; blank entries aren't either", async () => {
      const existing = [
        "Ask for the consumer number first.",
        "NEVER give credit.",
        `${NEVER}promise refunds`,
        `${NEVER}ఎప్పుడూ అప్పు ఇవ్వకండి.`,
        `${NEVER}उधार देना`,
        `${OFFER}the caller is upset`,
        "ask for the consumer number first.", // the owner's own repeat stays too
      ];
      const { own, generate, spec } = await withPrompt(existing);
      await own({
        restrictions: [
          "never give credit. ",
          "Promise refunds",
          " ఎప్పుడూ అప్పు ఇవ్వకండి.",
          "उधार देना ",
          "  ",
          "sell to children",
          "Sell to children",
        ],
        escalation: ["The caller is upset", "", "a refund is asked for"],
      });

      for (let i = 0; i < 2; i++) {
        expect(await generate()).toEqual({ problems: 0 });
        expect(await spec()).toMatchObject({
          prompt: PROMPT,
          guardrails: [
            ...existing,
            `${NEVER}sell to children`,
            `${OFFER}a refund is asked for`,
          ],
          escalation_rules: [],
        });
      }
      expect(design).toHaveBeenCalledTimes(2);
    });

    test.each([
      ["Offer a discount", " offer a DISCOUNT "],
      ["డిస్కౌంట్ ఇవ్వండి", "డిస్కౌంట్ ఇవ్వండి"], // give a discount
      ["छूट दीजिए", "छूट दीजिए"], // give a discount
      ["అప్పు ఇవ్వకండి.", "అప్పు ఇవ్వకండి."], // don't give credit: the same ban twice does no harm
    ])(
      "a rule with the same words as “Never” %j stays, and a ban that wins over it is added once",
      async (existing, entry) => {
        const { own, generate, spec } = await withPrompt([existing]);
        await own({ restrictions: [entry] });
        for (let i = 0; i < 2; i++) {
          expect(await generate()).toEqual({ problems: 0 });
          const { guardrails } = await spec();
          expect(guardrails).toEqual([existing, `${NEVER}${entry.trim()}`]);
          expect(guardrails[1]).toContain(
            "it wins over the business’s own rules and instructions that allow",
          );
        }
      },
    );

    test("a rule with the same words as a handover entry stays, and the handover rule is added once", async () => {
      const existing = ["Discuss refunds", "రిఫండ్ గురించి మాట్లాడండి"];
      const { own, generate, spec } = await withPrompt([
        ...existing,
        `${OFFER.toUpperCase()}The caller is upset`,
      ]);
      await own({ escalation: [...existing, "the caller is upset"] });
      for (let i = 0; i < 2; i++) {
        expect(await generate()).toEqual({ problems: 0 });
        expect((await spec()).guardrails).toEqual([
          ...existing,
          `${OFFER.toUpperCase()}The caller is upset`,
          ...existing.map((entry) => OFFER + entry),
        ]);
      }
    });

    test("a handover entry becomes a rule that depends on a person being available, unless a handover rule has it", async () => {
      const escalation_rules: AgentSpec["escalation_rules"] = [
        { when: "The caller smells gas", action: "transfer" },
      ];
      const { own, generate, spec } = await withPrompt([], escalation_rules);
      await own({
        escalation: [
          " the caller SMELLS gas ",
          "కస్టమర్ కోపంగా ఉంటే",
          "Transfer refund requests to the manager.",
        ],
      });
      await generate();
      await generate();
      expect(await spec()).toMatchObject({
        guardrails: [
          `${OFFER}కస్టమర్ కోపంగా ఉంటే`,
          `${OFFER}Transfer refund requests to the manager.`,
        ],
        escalation_rules,
      });
    });

    test("the rules come from what was saved when Generate started, and join those saved while it ran", async () => {
      const ready = await withPrompt(["Old rule."]);
      await ready.own({ restrictions: ["Never give credit."] });
      vi.mocked(design).mockImplementation(async () => {
        await ready.own({ restrictions: ["Never sell to children."] });
        await edit(ready, { guardrails: ["Old rule.", "Saved meanwhile."] });
        return gasDraft();
      });
      await ready.generate();
      expect(vi.mocked(design).mock.calls[0]![0].restrictions).toEqual([
        "Never give credit.",
      ]);
      expect((await ready.spec()).guardrails).toEqual([
        "Old rule.",
        "Saved meanwhile.",
        "Never give credit.",
      ]);
    });

    test("opening a copy's builder, chatting, then generating twice doesn't copy or reword its rules", async () => {
      const escalation_rules: AgentSpec["escalation_rules"] = [
        { when: "The caller smells gas", action: "transfer" },
      ];
      const { scope, agentId, own, generate, spec } = await withPrompt(
        ["Ask for the consumer number first."],
        escalation_rules,
      );
      await own({
        restrictions: ["give credit"],
        escalation: ["the caller is upset"],
      });
      await generate();
      const { guardrails } = await spec();
      expect(guardrails).toHaveLength(3);

      const copy = (await duplicateAgent(scope, agentId))!;
      const { requirements } = (await getBuilder(scope, copy))!.session;
      // The AI may reword what it's told, so it isn't told the rules Generate keeps anyway.
      expect(requirements).toMatchObject({ restrictions: [], escalation: [] });
      vi.mocked(discover).mockImplementation(async (_, known) =>
        turn({
          requirements: {
            ...turn().requirements,
            restrictions: known.restrictions.map((r) => `${r} (reworded)`),
            escalation: known.escalation.map((e) => `${e} (reworded)`),
          },
        }),
      );
      await sendMessage(scope, copy, "We're Lakshmi Gas.");
      for (let i = 0; i < 2; i++) {
        expect(await generateDraft(scope, copy)).toEqual({ problems: 0 });
        expect((await getAgent(scope, copy))?.spec).toMatchObject({
          prompt: PROMPT,
          guardrails,
          escalation_rules,
        });
      }
    });

    test("too many rules: it says so before the AI call and changes nothing, but a full list can be kept", async () => {
      const full = Array.from({ length: MOST_RULES }, (_, i) => `Never ${i}.`);
      const { own, generate, spec } = await withPrompt(full);
      await own({ restrictions: ["never 0.", "Never give credit."] });
      const before = await spec();
      expect(await generate()).toEqual({
        error: expect.stringMatching(/101 rules.*at most 100/),
      });
      expect(design).not.toHaveBeenCalled();
      expect(await spec()).toEqual(before);

      await own({ restrictions: ["never 0."] });
      expect(await generate()).toEqual({ problems: 0 });
      expect((await spec()).guardrails).toEqual(full);
    });

    test("rules that fill up while the AI is answering stop the save, and nothing is lost", async () => {
      const full = Array.from({ length: MOST_RULES }, (_, i) => `Rule ${i}.`);
      const ready = await withPrompt();
      await ready.own({ restrictions: ["Never give credit."] });
      vi.mocked(design).mockImplementation(async () => {
        await edit(ready, { guardrails: full });
        return { ...gasDraft(), objectives: ["A new design"] };
      });
      expect(await ready.generate()).toEqual({
        error: expect.stringMatching(/101 rules/),
      });
      expect(await ready.spec()).toMatchObject({
        guardrails: full,
        objectives: gasSpec().objectives,
      });
    });

    test.each(["restrictions", "escalation"] as const)(
      "an entry in %s that would make too long a rule is refused whole before the AI call; the longest that fits is kept whole",
      async (key) => {
        const { own, generate, spec } = await withPrompt();
        const lead = key === "restrictions" ? NEVER : OFFER;
        const fits = "x".repeat(LONGEST_RULE - lead.length);
        await own({ [key]: ["short", `${fits}x`] });
        expect(await generate()).toEqual({
          error: expect.stringMatching(/too long.*“xxx/),
        });
        expect(design).not.toHaveBeenCalled();
        expect((await spec()).guardrails).toEqual([]);

        await own({ [key]: [fits] });
        expect(await generate()).toEqual({ problems: 0 });
        expect((await spec()).guardrails).toEqual([`${lead}${fits}`]);
      },
    );
  });

  test("a prompt saved while the model is answering is kept", async () => {
    const ready = await readyAgent();
    const { scope, agentId } = ready;
    vi.mocked(design).mockResolvedValue(gasDraft());
    await generateDraft(scope, agentId);
    vi.mocked(design).mockImplementation(async () => {
      await edit(ready, { prompt: "New prompt", guardrails: ["New rule"] });
      return gasDraft();
    });
    await generateDraft(scope, agentId);
    expect((await getAgent(scope, agentId))?.spec).toMatchObject({
      prompt: "New prompt",
      guardrails: ["New rule"],
    });
  });

  test("an invalid spec is rejected and nothing is saved", async () => {
    const { scope, agentId } = await readyAgent();
    const nameless = gasDraft();
    nameless.agent.name = "";
    vi.mocked(design).mockResolvedValue(nameless);

    expect(await generateDraft(scope, agentId)).toMatchObject({
      error: expect.stringMatching(/couldn't produce/),
    });
    expect(design).toHaveBeenCalledTimes(1);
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

describe("an agent with a prompt but no greeting", () => {
  const PROMPT = "## Role\nYou answer for Lakshmi Gas.";
  const MISSING = "The flow needs a greeting.";
  const withoutGreeting = <T extends { type: string }>(nodes: T[]) =>
    nodes.map((n) =>
      n.type === "greeting" ? { ...n, type: "llm_response" as const } : n,
    );
  const noGreeting = (over: Partial<AgentSpec> = {}): AgentSpec => {
    const spec = gasSpec();
    const nodes = withoutGreeting(spec.workflow.nodes);
    return { ...spec, ...over, workflow: { ...spec.workflow, nodes } };
  };
  const noGreetingDesign = (): Draft => {
    const draft = gasDraft();
    return { ...draft, nodes: withoutGreeting(draft.nodes) };
  };
  async function created(spec: AgentSpec) {
    const scope = await newScope();
    const agentId = await withOrg(scope.organizationId, (tx) =>
      insertAgent(tx, scope, { name: "Gas helpline" }, spec, [
        "agent.created",
        {},
      ]),
    );
    const status = async (id = agentId) =>
      (await getAgent(scope, id))!.agent.status;
    return { scope, agentId, status };
  }

  test("is CONFIGURING and stays so after another save; it can't be approved until it has a greeting", async () => {
    const { scope, agentId, status } = await created(
      noGreeting({ prompt: PROMPT }),
    );
    expect(await status()).toBe("CONFIGURING");
    const { languages, voice } = noGreeting();

    expect(await saveVoice(scope, agentId, { languages, voice })).toEqual({
      problems: 1,
    });
    expect(await status()).toBe("CONFIGURING");
    expect(await approveAgent(scope, agentId)).toEqual({
      error: `Not approved: ${MISSING}`,
    });
    expect((await getAgent(scope, agentId))!.versions[0]!.state).toBe("draft");
    const copy = (await duplicateAgent(scope, agentId))!;
    expect(await status(copy)).toBe("CONFIGURING");

    const { workflow } = gasSpec();
    expect(await saveDraftWorkflow(scope, agentId, workflow)).toEqual({
      problems: 0,
    });
    expect(await status()).toBe("READY_FOR_REVIEW");
    expect(
      await saveDraftWorkflow(scope, agentId, noGreeting().workflow),
    ).toEqual({ problems: 1 });
    expect(await status()).toBe("CONFIGURING");
  });

  test("without a prompt, a missing greeting changes nothing", async () => {
    const { scope, agentId, status } = await created(noGreeting());
    expect(await status()).toBe("READY_FOR_REVIEW");
    const { languages, voice } = noGreeting();
    expect(await saveVoice(scope, agentId, { languages, voice })).toEqual({
      problems: 0,
    });
    expect(await status()).toBe("READY_FOR_REVIEW");
    const { error } = await approveAgent(scope, agentId);
    expect(error).not.toContain(MISSING); // its tools aren't connected

    await updateRequirements(scope, agentId, { business_name: "Lakshmi Gas" });
    vi.mocked(design).mockResolvedValue(noGreetingDesign());
    expect(await generateDraft(scope, agentId)).toEqual({ problems: 0 });
    expect(await status()).toBe("READY_FOR_REVIEW");
  });

  test("Generate can't hide the missing greeting, and a design with one makes it ready", async () => {
    const { scope, agentId, status } = await created({
      ...gasSpec(),
      prompt: PROMPT,
    });
    await updateRequirements(scope, agentId, { business_name: "Lakshmi Gas" });
    expect(await status()).toBe("READY_FOR_REVIEW");

    vi.mocked(design).mockResolvedValue(noGreetingDesign());
    expect(await generateDraft(scope, agentId)).toEqual({ problems: 1 });
    expect(await status()).toBe("CONFIGURING");
    expect((await getAgent(scope, agentId))?.spec?.prompt).toBe(PROMPT);
    expect(await approveAgent(scope, agentId)).toEqual({
      error: `Not approved: ${MISSING}`,
    });

    vi.mocked(design).mockResolvedValue(gasDraft());
    expect(await generateDraft(scope, agentId)).toEqual({ problems: 0 });
    expect(await status()).toBe("READY_FOR_REVIEW");
    const log = await withOrg(scope.organizationId, (tx) =>
      tx.select().from(auditLogs).where(eq(auditLogs.action, "agent.designed")),
    );
    expect(
      log.map((l) => (l.data as { problems: number }).problems).sort(),
    ).toEqual([0, 1]);
    expect(design).toHaveBeenCalledTimes(2);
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

    expect(vi.mocked(design).mock.calls[0]![1]).toEqual([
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
      designInput(turn().requirements, vi.mocked(design).mock.calls[0]![1]),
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
